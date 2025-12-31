import { EventEmitter } from 'node:events'

import { describe, expect, it } from 'vitest'

import { buildJournalReceipt } from '../../api/_lib/hpi-runner/receipt.js'
import {
  CONTROL_SCHEMA,
  FRAME_SCHEMA,
  ROSTER_SCHEMA,
  TIMINGS,
  createProtocol,
  parseRosterFrame,
  parseTarget,
  runSupervisor,
} from '../../scripts/compute-holdings-price-index.mjs'

const TARGET = '2026-09-24'
const RUN_ID = '2026-09-24-2026-09-29T193000000Z'
const SHA = 'ab'.repeat(32)
const POLICY = { me: 'owner', golden: 'golden-policy' }
const resolvePolicyId = (pid) => POLICY[pid] ?? null
const at = (iso) => () => Date.parse(iso)

const entry = (portfolioId) => ({
  portfolioId,
  outcome: 'up_to_date',
  outcomeClass: 0,
  stage: 'done',
  detail: null,
  headObserved: true,
  head: { planHash: SHA, versionToken: '7', latestObservationDate: TARGET, latestRecordHash: SHA },
  headReadback: 'verified',
  basisHead: { planHash: SHA, versionToken: '7' },
  repair: { scan: 'complete', actions: [], cleanupClass: 0 },
  dates: [],
})

function framer(runId = RUN_ID) {
  let seq = 0
  return (type, stage, payload, over = {}) => ({
    schema: FRAME_SCHEMA,
    type,
    runId,
    seq: (seq += 1),
    stage,
    at: '2026-09-29T19:30:01.000Z',
    payload,
    ...over,
  })
}
const journal = (over) =>
  buildJournalReceipt({ runId: RUN_ID, mode: 'shadow', targetDate: TARGET, ...over })
const protocol = () =>
  createProtocol({ runId: RUN_ID, mode: 'shadow', targetDate: TARGET, resolvePolicyId })

/** drive a protocol up to RUNNING with roster [golden, me, stranger], scoped [golden, me] */
function toRunning() {
  const p = protocol()
  const f = framer()
  p.accept(f('auth_ready', 'auth', null))
  p.accept(
    f('scope_ready', 'scope', {
      roster: ['golden', 'me', 'stranger'],
      scoped: ['golden', 'me'],
      notScoped: ['stranger'],
    })
  )
  p.checkScope(['golden', 'me', 'stranger'])
  p.commitScope()
  p.accept(f('preflight_done', 'preflight', { portfolioId: 'golden', verdict: 'ok' }))
  p.accept(f('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
  p.accept(f('preflight_ok', 'preflight', { checked: ['golden', 'me'], blockers: [] }))
  return { p, f }
}

describe('compute-holdings-price-index · target (B15, G4, G8)', () => {
  // 2026-09-25(Fri) Mid-Autumn and 2026-09-28(Mon) Teacher's Day are market holidays; 2026-10-09(Fri) too
  it.each([
    ['2026-09-29(Tue) 03:30 after two holidays', '2026-09-29T03:30:00+08:00', '2026-09-24'],
    ['2026-09-30(Wed) 03:30', '2026-09-30T03:30:00+08:00', '2026-09-29'],
    ['2026-10-03(Sat) 03:30', '2026-10-03T03:30:00+08:00', '2026-10-02'],
    ['2026-10-05(Mon) 03:30', '2026-10-05T03:30:00+08:00', '2026-10-02'],
    ['2026-10-12(Mon) 03:30 after a Friday holiday', '2026-10-12T03:30:00+08:00', '2026-10-08'],
    ['2026-09-30(Wed) 22:30 still before today', '2026-09-30T22:30:00+08:00', '2026-09-29'],
    ['2026-09-29(Tue) 23:59 Taipei is 15:59 UTC', '2026-09-29T15:59:00Z', '2026-09-24'],
  ])('default target at %s is the last trading day before today', (_label, iso, expected) => {
    expect(parseTarget(['--mode', 'shadow'], { now: at(iso) })).toEqual({
      ok: true,
      mode: 'shadow',
      targetDate: expected,
      portfolio: null,
      canary: null,
    })
  })

  it('an explicit target: today allowed, tomorrow / holiday / malformed rejected', () => {
    const now = at('2026-09-30T23:00:00+08:00')
    expect(parseTarget(['--mode', 'promote', '--target-date', '2026-09-30'], { now }).ok).toBe(true)
    for (const [date, detail] of [
      ['2026-10-01', '--target-date: "2026-10-01"'],
      ['2026-09-25', '--target-date: "2026-09-25"'],
      ['2026-9-30', '--target-date: "2026-9-30"'],
    ])
      expect(parseTarget(['--mode', 'shadow', '--target-date', date], { now })).toEqual({
        ok: false,
        mode: 'shadow',
        targetDate: date,
        detail,
      })
  })

  it('mode: required; missing or invalid ⇒ null with the option in detail (G4)', () => {
    const now = at('2026-09-30T03:30:00+08:00')
    expect(parseTarget([], { now })).toMatchObject({
      ok: false,
      mode: null,
      detail: '--mode: missing',
    })
    expect(parseTarget(['--mode'], { now })).toMatchObject({
      mode: null,
      detail: '--mode: missing',
    })
    expect(parseTarget(['--mode', 'prod'], { now })).toMatchObject({ detail: '--mode: "prod"' })
    expect(parseTarget(['--mode', 'shadow', '--mode', 'promote'], { now })).toMatchObject({
      ok: false,
      detail: '--mode (repeated): "promote"',
    })
    expect(parseTarget(['--mode', 'shadow', '--dry-run'], { now })).toMatchObject({
      ok: false,
      detail: 'unknown argument: "--dry-run"',
    })
    expect(parseTarget(['--mode', `x${'y'.repeat(400)}`], { now }).detail).toHaveLength(200)
  })

  it('--portfolio must already be a roster id; nothing is trimmed (G1)', () => {
    const now = at('2026-09-30T03:30:00+08:00')
    expect(parseTarget(['--mode', 'shadow', '--portfolio', 'me'], { now })).toMatchObject({
      ok: true,
      portfolio: 'me',
    })
    for (const bad of [' me', 'me ', '', 'a/b', '..x'])
      expect(parseTarget(['--mode', 'shadow', '--portfolio', bad], { now })).toMatchObject({
        ok: false,
        detail: `--portfolio: ${JSON.stringify(bad)}`,
      })
  })
})

describe('compute-holdings-price-index · canary flags (G9)', () => {
  const now = at('2026-09-30T03:30:00+08:00')
  it('--force-exit takes only 2; --hang takes no value; they exclude each other and --portfolio', () => {
    expect(parseTarget(['--mode', 'shadow', '--force-exit', '2'], { now })).toMatchObject({
      ok: true,
      canary: 'force-exit',
    })
    expect(parseTarget(['--mode', 'shadow', '--hang'], { now })).toMatchObject({
      ok: true,
      canary: 'hang',
    })
    for (const [argv, detail] of [
      [['--mode', 'shadow', '--force-exit', '1'], '--force-exit: "1"'],
      [['--mode', 'shadow', '--force-exit'], '--force-exit: missing'],
      [['--mode', 'shadow', '--force-exit', '2', '--hang'], '--force-exit / --hang: exclusive'],
      [
        ['--mode', 'shadow', '--hang', '--portfolio', 'me'],
        '--portfolio: not allowed with --force-exit / --hang',
      ],
      [['--mode', 'shadow', '--hang', '--hang'], '--hang (repeated): true'],
      [['--force-exit', '2'], '--mode: missing'],
    ])
      expect(parseTarget(argv, { now })).toMatchObject({ ok: false, detail })
  })
})

describe('compute-holdings-price-index · decision timings (§3.7 B, G1)', () => {
  it('are exactly the decision values', () => {
    expect(TIMINGS).toEqual({
      authWatchdogMs: 120_000,
      enumeratorWatchdogMs: 120_000,
      rollingWatchdogMs: 300_000,
      killAfterTermMs: 10_000,
      workerExitWaitMs: 10_000,
      killAfterLateTermMs: 5_000,
    })
    expect(Object.isFrozen(TIMINGS)).toBe(true)
  })
})

describe('compute-holdings-price-index · frame outer (G3)', () => {
  const good = () => framer()('auth_ready', 'auth', null)
  it.each([
    ['key order', (f) => ({ type: f.type, ...f })],
    ['extra key', (f) => ({ ...f, extra: 1 })],
    ['schema', (f) => ({ ...f, schema: 'hpi-ipc-frame-v2' })],
    ['runId', (f) => ({ ...f, runId: '2026-09-24-2026-09-29T193000001Z' })],
    ['seq starts at 1', (f) => ({ ...f, seq: 2 })],
    ['seq is an integer', (f) => ({ ...f, seq: 1.5 })],
    ['at is toISOString bytes', (f) => ({ ...f, at: '2026-09-29T19:30:01Z' })],
    ['unknown type', (f) => ({ ...f, type: 'heartbeat' })],
    ['auth_ready stage', (f) => ({ ...f, stage: 'scope' })],
    ['auth_ready payload', (f) => ({ ...f, payload: {} })],
  ])('rejects %s', (_label, mutate) => {
    expect(() => protocol().accept(mutate(good()))).toThrow()
  })

  it('accepts the exact frame, and progress needs outer stage === payload.stage', () => {
    const p = protocol()
    const f = framer()
    expect(p.accept(f('auth_ready', 'auth', null))).toEqual({ kind: 'auth_ready' })
    expect(() =>
      p.accept(f('progress', 'scope', { portfolioId: null, stage: 'enumeration' }))
    ).toThrow(/payload.stage differs/u)
  })

  it('a seq gap after a good frame is rejected', () => {
    const p = protocol()
    const f = framer()
    p.accept(f('auth_ready', 'auth', null))
    f('progress', 'enumeration', null) // consumes seq 2 without sending it
    expect(() =>
      p.accept(f('progress', 'enumeration', { portfolioId: null, stage: 'enumeration' }))
    ).toThrow(/seq must be 2/u)
  })
})

describe('compute-holdings-price-index · five states and scope ack (§3.7 B, G2)', () => {
  it('before auth_ready only auth_ready or an auth / runner_bug terminal is legal', () => {
    const f = framer()
    expect(() =>
      protocol().accept(f('progress', 'enumeration', { portfolioId: null, stage: 'enumeration' }))
    ).toThrow(/not legal in AWAIT_AUTH|AWAIT_AUTH/u)
    const auth = journal({ stage: 'auth', outcome: 'prerequisite_missing', detail: 'no token' })
    expect(protocol().accept(framer()('terminal', 'auth', auth))).toEqual({
      kind: 'terminal',
      receipt: auth,
    })
    const enumeration = journal({ stage: 'enumeration', outcome: 'prerequisite_missing' })
    expect(() => protocol().accept(framer()('terminal', 'enumeration', enumeration))).toThrow(
      /not legal in AWAIT_AUTH/u
    )
  })

  it('scope_ready is provisional: every frame before the ack is malformed, the partition stays empty', () => {
    // a fresh protocol per probe: the first malformed frame latches in production, and a rejected frame
    // does not advance seq, so a second probe on the same instance would fail on seq instead
    const pending = () => {
      const p = protocol()
      const f = framer()
      p.accept(f('auth_ready', 'auth', null))
      expect(
        p.accept(
          f('scope_ready', 'scope', { roster: ['me', 'x y'], scoped: ['me'], notScoped: ['x y'] })
        )
      ).toEqual({ kind: 'scope_pending' })
      return { p, f }
    }
    const a = pending()
    expect(a.p.synthetic('hang', null)).toMatchObject({
      blockers: [],
      portfolios: [],
      interrupted: [],
    })
    // a progress frame would otherwise pass as AWAIT_SCOPE progress and reset the rolling watchdog
    expect(() =>
      a.p.accept(a.f('progress', 'scope', { portfolioId: null, stage: 'scope' }))
    ).toThrow(/before the scope was accepted/u)
    const b = pending()
    const bug = journal({ stage: 'runner_bug', outcome: 'runner_bug' })
    expect(() => b.p.accept(b.f('terminal', 'runner_bug', bug))).toThrow(
      /before the scope was accepted/u
    )
  })

  it('checkScope compares the held roster and re-resolves both halves; it commits nothing', () => {
    const scoped = () => {
      const p = protocol()
      const f = framer()
      p.accept(f('auth_ready', 'auth', null))
      p.accept(
        f('scope_ready', 'scope', {
          roster: ['golden', 'me', 'stranger'],
          scoped: ['golden', 'me'],
          notScoped: ['stranger'],
        })
      )
      return p
    }
    expect(() => scoped().checkScope(['golden', 'me'])).toThrow(/differs from the supervisor-held/u)
    const ack = scoped().checkScope(['golden', 'me', 'stranger'])
    expect(ack).toEqual({ schema: CONTROL_SCHEMA, type: 'scope_accepted', runId: RUN_ID })

    const p = scoped()
    p.checkScope(['golden', 'me', 'stranger'])
    expect(p.scopePending).toBe(true) // not committed until the orchestration queued the ack
    expect(p.synthetic('hang', null).blockers).toEqual([])
    p.commitScope()
    expect(p.phase).toBe('AWAIT_PREFLIGHT')
    expect(p.synthetic('hang', null)).toMatchObject({
      blockers: [{ portfolioId: 'stranger', outcome: 'portfolio_not_scoped' }],
      interrupted: ['golden', 'me'],
    })
  })

  it('a worker that moves a mapped pid into notScoped, or an unmapped one into scoped, is caught', () => {
    const run = (payload) => {
      const p = protocol()
      const f = framer()
      p.accept(f('auth_ready', 'auth', null))
      p.accept(f('scope_ready', 'scope', payload))
      return () => p.checkScope(payload.roster)
    }
    expect(run({ roster: ['golden', 'me'], scoped: ['me'], notScoped: ['golden'] })).toThrow(
      /notScoped golden maps to a policy id/u
    )
    expect(run({ roster: ['me', 'stranger'], scoped: ['me', 'stranger'], notScoped: [] })).toThrow(
      /scoped stranger/u
    )
  })

  it('scope_ready payload grammar: sorted, unique, disjoint, union === roster', () => {
    const bad = [
      { roster: ['me', 'golden'], scoped: ['golden', 'me'], notScoped: [] },
      { roster: ['golden', 'me'], scoped: ['golden'], notScoped: [] },
      { roster: ['me'], scoped: ['me'], notScoped: ['me'] },
      { roster: [' me'], scoped: [], notScoped: [' me'] },
      { roster: ['me'], scoped: ['me'] },
    ]
    for (const payload of bad) {
      const p = protocol()
      const f = framer()
      p.accept(f('auth_ready', 'auth', null))
      expect(() => p.accept(f('scope_ready', 'scope', payload))).toThrow()
    }
  })

  it('an empty scope: after the ack only a scope terminal (or runner_bug) is legal', () => {
    const p = protocol()
    const f = framer()
    p.accept(f('auth_ready', 'auth', null))
    p.accept(
      f('scope_ready', 'scope', { roster: ['stranger'], scoped: [], notScoped: ['stranger'] })
    )
    p.checkScope(['stranger'])
    p.commitScope()
    expect(() =>
      p.accept(f('progress', 'scope', { portfolioId: null, stage: 'scope' }), 'x')
    ).toThrow(/AWAIT_SCOPE progress/u)
    const q = protocol()
    const g = framer()
    q.accept(g('auth_ready', 'auth', null))
    q.accept(
      g('scope_ready', 'scope', { roster: ['stranger'], scoped: [], notScoped: ['stranger'] })
    )
    q.checkScope(['stranger'])
    q.commitScope()
    const scope = journal({
      stage: 'scope',
      outcome: 'ok',
      blockers: [{ portfolioId: 'stranger', outcome: 'portfolio_not_scoped' }],
    })
    expect(q.accept(g('terminal', 'scope', scope)).kind).toBe('terminal')
  })

  it('preflight: every scoped pid once, then preflight_ok; behind only after all were checked', () => {
    const start = () => {
      const p = protocol()
      const f = framer()
      p.accept(f('auth_ready', 'auth', null))
      p.accept(
        f('scope_ready', 'scope', {
          roster: ['golden', 'me', 'stranger'],
          scoped: ['golden', 'me'],
          notScoped: ['stranger'],
        })
      )
      p.checkScope(['golden', 'me', 'stranger'])
      p.commitScope()
      return { p, f }
    }
    let { p, f } = start()
    expect(() =>
      p.accept(f('preflight_done', 'preflight', { portfolioId: 'stranger', verdict: 'ok' }))
    ).toThrow(/outside scope/u)
    ;({ p, f } = start())
    p.accept(f('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'behind' }))
    const early = journal({
      stage: 'preflight',
      outcome: 'target_behind_head',
      blockers: [
        { portfolioId: 'me', outcome: 'target_behind_head' },
        { portfolioId: 'stranger', outcome: 'portfolio_not_scoped' },
      ],
    })
    expect(() => p.accept(f('terminal', 'preflight', early))).toThrow(/before every scoped head/u)
    ;({ p, f } = start())
    p.accept(f('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    expect(() =>
      p.accept(f('preflight_ok', 'preflight', { checked: ['golden', 'me'], blockers: [] }))
    ).toThrow(/before every scoped head was checked ok/u)
    ;({ p, f } = start())
    p.accept(f('preflight_done', 'preflight', { portfolioId: 'golden', verdict: 'behind' }))
    p.accept(f('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    const behind = journal({
      stage: 'preflight',
      outcome: 'target_behind_head',
      blockers: [
        { portfolioId: 'golden', outcome: 'target_behind_head' },
        { portfolioId: 'stranger', outcome: 'portfolio_not_scoped' },
      ],
    })
    expect(p.accept(f('terminal', 'preflight', behind)).kind).toBe('terminal')
  })

  it('a worker terminal whose partition differs from the supervisor state is malformed', () => {
    const { p, f } = toRunning()
    p.accept(f('portfolio_done', 'run', entry('golden')))
    p.accept(f('portfolio_done', 'run', entry('me')))
    const noBlocker = journal({
      stage: 'run',
      outcome: 'up_to_date',
      portfolios: [entry('golden'), entry('me')],
    })
    expect(() => p.accept(f('terminal', 'run', noBlocker))).toThrow(/partition/u)
  })

  it('run terminal: every scoped pid reported, same bytes as its portfolio_done', () => {
    let { p, f } = toRunning()
    p.accept(f('portfolio_done', 'run', entry('golden')))
    const blockers = [{ portfolioId: 'stranger', outcome: 'portfolio_not_scoped' }]
    const partial = journal({
      stage: 'run',
      outcome: 'up_to_date',
      portfolios: [entry('golden')],
      blockers,
    })
    expect(() => p.accept(f('terminal', 'run', partial))).toThrow(/partition/u)
    ;({ p, f } = toRunning())
    p.accept(f('portfolio_done', 'run', entry('golden')))
    p.accept(f('portfolio_done', 'run', entry('me')))
    // grammar-valid, different bytes from the portfolio_done the supervisor holds
    const other = { ...entry('me'), head: { ...entry('me').head, versionToken: '8' } }
    const tampered = journal({
      stage: 'run',
      outcome: 'up_to_date',
      portfolios: [entry('golden'), other],
      blockers,
    })
    expect(() => p.accept(f('terminal', 'run', tampered))).toThrow(/partition/u)
    const good = journal({
      stage: 'run',
      outcome: 'up_to_date',
      portfolios: [entry('golden'), entry('me')],
      blockers,
    })
    expect(p.accept(f('terminal', 'run', good))).toEqual({ kind: 'terminal', receipt: good })
    expect(p.accept(f('progress', 'pipeline', { portfolioId: 'me', stage: 'pipeline' }))).toEqual({
      kind: 'ignored',
    })
  })

  it('RUNNING: progress names a scoped pid and a run stage; portfolio_done once per pid', () => {
    const { p, f } = toRunning()
    expect(() =>
      p.accept(f('progress', 'preflight', { portfolioId: 'me', stage: 'preflight' }))
    ).toThrow()
    const g = toRunning()
    expect(() =>
      g.p.accept(g.f('progress', 'pipeline', { portfolioId: 'stranger', stage: 'pipeline' }))
    ).toThrow()
    const h = toRunning()
    h.p.accept(h.f('portfolio_done', 'run', entry('me')))
    expect(() => h.p.accept(h.f('portfolio_done', 'run', entry('me')))).toThrow(/twice/u)
    expect(p.phase).toBe('RUNNING')
  })

  it('a terminal whose mode or targetDate differs from the supervisor target is malformed', () => {
    const p = protocol()
    const other = buildJournalReceipt({
      runId: RUN_ID,
      mode: 'promote',
      targetDate: TARGET,
      stage: 'auth',
      outcome: 'prerequisite_missing',
    })
    expect(() => p.accept(framer()('terminal', 'auth', other))).toThrow(/mode \/ targetDate/u)
  })

  it('synthetic receipts use the partition of the phase they latch in', () => {
    expect(protocol().synthetic('auth', 'x')).toMatchObject({
      stage: 'auth',
      outcome: 'prerequisite_missing',
      exitCode: 2,
      blockers: [],
      portfolios: [],
      interrupted: [],
    })
    const { p, f } = toRunning()
    p.accept(f('portfolio_done', 'run', entry('golden')))
    expect(p.synthetic('signal', 'SIGTERM')).toMatchObject({
      stage: 'signal',
      outcome: 'interrupted',
      exitCode: 2,
      blockers: [{ portfolioId: 'stranger', outcome: 'portfolio_not_scoped' }],
      portfolios: [entry('golden')],
      interrupted: ['me'],
    })
  })
})

describe('compute-holdings-price-index · roster frame (G1)', () => {
  const frame = (over) => ({
    schema: ROSTER_SCHEMA,
    runId: RUN_ID,
    roster: ['me'],
    error: null,
    ...over,
  })
  it('accepts a roster or an error, never both or neither', () => {
    expect(parseRosterFrame(frame(), RUN_ID)).toEqual({ roster: ['me'], error: null })
    expect(parseRosterFrame(frame({ roster: null, error: 'unreadable' }), RUN_ID)).toEqual({
      roster: null,
      error: 'unreadable',
    })
    expect(parseRosterFrame(frame({ roster: [] }), RUN_ID)).toEqual({ roster: [], error: null })
    for (const bad of [
      frame({ error: 'x' }),
      frame({ roster: null }),
      frame({ roster: null, error: '' }),
      frame({ roster: ['me', 'golden'] }),
      frame({ roster: ['me', 'me'] }),
      frame({ roster: ['a/b'] }),
      frame({ schema: FRAME_SCHEMA }),
      { ...frame(), extra: 1 },
      { runId: RUN_ID, schema: ROSTER_SCHEMA, roster: ['me'], error: null },
    ])
      expect(() => parseRosterFrame(bad, RUN_ID)).toThrow()
    expect(() => parseRosterFrame(frame({ runId: 'x' }), RUN_ID)).toThrow(/runId/u)
  })
})

// ---------- orchestration with fake children and a manual clock ----------

function harness({
  argv = ['--mode', 'shadow', '--target-date', TARGET],
  now,
  writeFails = false,
} = {}) {
  let clock = 0
  const pending = []
  const timers = {
    setTimeout(fn, ms) {
      const handle = { due: clock + ms, fn, cleared: false }
      pending.push(handle)
      return handle
    },
    clearTimeout(handle) {
      if (handle) handle.cleared = true
    },
  }
  const events = []
  const lines = []
  const logs = []
  const children = []
  const signals = new EventEmitter()
  function fork(file, args) {
    const child = new EventEmitter()
    child.args = args
    child.role = args.includes('--role') ? 'enumerator' : 'worker'
    child.connected = true
    child.stdout = null
    child.sent = []
    child.send = (message, callback) => {
      child.sent.push(message)
      events.push(`${child.role}:recv:${message.type}`)
      if (callback) queueMicrotask(() => callback(child.sendError ?? null))
      return true
    }
    child.kill = (signal) => {
      events.push(`${child.role}:${signal}`)
      if (child.onKill) child.onKill(signal)
      return true
    }
    child.die = (code = null, signal = null) => {
      child.connected = false
      child.emit('exit', code, signal)
      child.emit('close', code, signal)
    }
    // the ordering Node does not promise away: 'exit' first, the last IPC message after it, then 'close'
    child.dieWithLateMessage = (message, code = 0) => {
      child.connected = false
      child.emit('exit', code, null)
      child.emit('message', message)
      child.emit('close', code, null)
    }
    children.push(child)
    events.push(`fork:${child.role}`)
    return child
  }
  const promise = runSupervisor({
    argv,
    now: now ?? at('2026-09-29T19:30:00.000Z'),
    fork,
    workerPath: '/fake/worker.js',
    timers,
    signals,
    writeLine: async (line) => {
      if (writeFails) throw new Error('EPIPE: stdout closed')
      events.push('stdout')
      lines.push(JSON.parse(line))
    },
    log: (line) => logs.push(line),
    resolvePolicyId,
  })
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  }
  async function advance(ms) {
    const until = clock + ms
    for (;;) {
      await flush()
      const next = pending
        .filter((h) => !h.cleared && h.due <= until)
        .sort((a, b) => a.due - b.due)[0]
      if (!next) break
      clock = next.due
      next.cleared = true
      next.fn()
    }
    clock = until
    await flush()
  }
  const worker = () => children.find((c) => c.role === 'worker')
  const enumerator = () => children.find((c) => c.role === 'enumerator')
  const frames = framer(RUN_ID)
  return {
    promise,
    events,
    lines,
    logs,
    children,
    signals,
    advance,
    flush,
    worker,
    enumerator,
    frames,
  }
}
const scopeFrame = (f, roster, scoped, notScoped) =>
  f('scope_ready', 'scope', { roster, scoped, notScoped })

describe('compute-holdings-price-index · orchestration', () => {
  it('invalid target: one journal line, no fork, exit 1 (W1)', async () => {
    const h = harness({ argv: ['--mode', 'nope'] })
    expect(await h.promise).toBe(1)
    expect(h.children).toHaveLength(0)
    expect(h.lines).toEqual([
      expect.objectContaining({
        runId: null,
        mode: null,
        stage: 'target',
        outcome: 'invalid_target',
        exitCode: 1,
        detail: '--mode: "nope"',
      }),
    ])
  })

  it('auth watchdog: TERM at 120 s, KILL 10 s later, and the journal only after the reap', async () => {
    const h = harness()
    await h.advance(119_999)
    expect(h.events).toEqual(['fork:worker'])
    await h.advance(1)
    expect(h.events).toEqual(['fork:worker', 'worker:SIGTERM'])
    await h.advance(10_000)
    expect(h.events).toEqual(['fork:worker', 'worker:SIGTERM', 'worker:SIGKILL'])
    expect(h.lines).toEqual([])
    h.worker().die(null, 'SIGKILL')
    expect(await h.promise).toBe(2)
    expect(h.events.at(-1)).toBe('stdout')
    expect(h.lines).toEqual([
      expect.objectContaining({ stage: 'auth', outcome: 'prerequisite_missing', exitCode: 2 }),
    ])
  })

  it('a worker terminal is written first, then the worker gets 10 s to leave by itself', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] })
    const w = h.worker()
    expect(w.args).toEqual([
      '--run-id',
      RUN_ID,
      '--started-at',
      '2026-09-29T19:30:00.000Z',
      '--mode',
      'shadow',
      '--target-date',
      TARGET,
      '--portfolio',
      'me',
    ])
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    await h.flush()
    expect(h.enumerator()).toBeUndefined() // --portfolio: the CLI value is the held roster
    expect(w.sent).toEqual([{ schema: CONTROL_SCHEMA, type: 'scope_accepted', runId: RUN_ID }])
    w.emit('message', h.frames('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    w.emit('message', h.frames('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }))
    w.emit('message', h.frames('portfolio_done', 'run', entry('me')))
    const run = journal({ stage: 'run', outcome: 'up_to_date', portfolios: [entry('me')] })
    w.emit('message', h.frames('terminal', 'run', run))
    await h.flush()
    expect(h.lines).toEqual([run])
    await h.advance(9_999)
    expect(h.events.filter((e) => e.startsWith('worker:SIG'))).toEqual([])
    w.die(0, null)
    expect(await h.promise).toBe(0)
  })

  it('a worker that stays after its terminal: TERM at 10 s, KILL 5 s later', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] })
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    await h.flush()
    w.emit('message', h.frames('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    w.emit('message', h.frames('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }))
    w.emit('message', h.frames('portfolio_done', 'run', entry('me')))
    w.emit(
      'message',
      h.frames(
        'terminal',
        'run',
        journal({ stage: 'run', outcome: 'up_to_date', portfolios: [entry('me')] })
      )
    )
    await h.advance(10_000)
    expect(h.events.filter((e) => e.startsWith('worker:SIG'))).toEqual(['worker:SIGTERM'])
    await h.advance(5_000)
    expect(h.events.filter((e) => e.startsWith('worker:SIG'))).toEqual([
      'worker:SIGTERM',
      'worker:SIGKILL',
    ])
    w.die(null, 'SIGKILL')
    expect(await h.promise).toBe(0)
  })

  it('a worker that ends without a terminal is a runner bug (exit 1)', async () => {
    const h = harness()
    h.worker().emit('message', h.frames('auth_ready', 'auth', null))
    h.worker().die(0, null)
    await h.flush()
    // the enumerator started at auth_ready is still alive: it is reaped before the journal is written
    expect(h.events.filter((e) => e.startsWith('enumerator:SIG'))).toEqual(['enumerator:SIGTERM'])
    expect(h.lines).toEqual([])
    h.enumerator().die(null, 'SIGTERM')
    expect(await h.promise).toBe(1)
    expect(h.lines).toEqual([
      expect.objectContaining({ stage: 'runner_bug', outcome: 'runner_bug', exitCode: 1 }),
    ])
  })

  it('a malformed frame: TERM, KILL, reap, then runner_bug', async () => {
    const h = harness()
    h.worker().emit('message', { ...h.frames('auth_ready', 'auth', null), seq: 5 })
    await h.flush()
    expect(h.events).toEqual(['fork:worker', 'worker:SIGTERM'])
    h.worker().die(null, 'SIGTERM')
    expect(await h.promise).toBe(1)
    expect(h.lines[0].detail).toMatch(/^malformed frame: frame seq must be 1/u)
  })

  it('the enumerator starts only after auth_ready, and the ack waits for both halves', async () => {
    const h = harness()
    const w = h.worker()
    expect(h.enumerator()).toBeUndefined()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    const e = h.enumerator()
    expect(e.args.slice(0, 2)).toEqual(['--role', 'enumerate'])
    w.emit('message', scopeFrame(h.frames, ['golden', 'me'], ['golden', 'me'], []))
    await h.flush()
    expect(w.sent).toEqual([]) // roster not here yet
    e.emit('message', {
      schema: ROSTER_SCHEMA,
      runId: RUN_ID,
      roster: ['golden', 'me'],
      error: null,
    })
    await h.flush()
    expect(w.sent).toEqual([{ schema: CONTROL_SCHEMA, type: 'scope_accepted', runId: RUN_ID }])
  })

  it('the roster may arrive first', async () => {
    const h = harness()
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    h.enumerator().emit('message', {
      schema: ROSTER_SCHEMA,
      runId: RUN_ID,
      roster: ['me'],
      error: null,
    })
    await h.flush()
    expect(w.sent).toEqual([])
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    await h.flush()
    expect(w.sent).toHaveLength(1)
  })

  it.each([
    ['an enumerator error', { roster: null, error: 'registry unreadable' }, 'enumeration', 2],
    [
      'a roster the worker did not report',
      { roster: ['golden', 'me'], error: null },
      'runner_bug',
      1,
    ],
  ])('%s', async (_label, roster, stage, code) => {
    const h = harness()
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    h.enumerator().emit('message', { schema: ROSTER_SCHEMA, runId: RUN_ID, ...roster })
    await h.flush()
    expect(w.sent).toEqual([])
    expect(h.events.filter((ev) => ev.endsWith('SIGTERM')).sort()).toEqual([
      'enumerator:SIGTERM',
      'worker:SIGTERM',
    ])
    w.die(null, 'SIGTERM')
    h.enumerator().die(0, null)
    expect(await h.promise).toBe(code)
    expect(h.lines).toEqual([
      expect.objectContaining({ stage, blockers: [], portfolios: [], interrupted: [] }),
    ])
  })

  it('an enumerator that ends without a roster, or never answers, is caught', async () => {
    const silent = harness()
    silent.worker().emit('message', silent.frames('auth_ready', 'auth', null))
    silent.enumerator().die(0, null)
    silent.worker().die(null, 'SIGTERM')
    expect(await silent.promise).toBe(1)
    expect(silent.lines[0].detail).toMatch(/enumerator exited .* without a roster/u)

    const slow = harness()
    slow.worker().emit('message', slow.frames('auth_ready', 'auth', null))
    await slow.advance(120_000)
    expect(slow.events.filter((ev) => ev.endsWith('SIGTERM')).sort()).toEqual([
      'enumerator:SIGTERM',
      'worker:SIGTERM',
    ])
    slow.worker().die(null, 'SIGTERM')
    slow.enumerator().die(null, 'SIGTERM')
    expect(await slow.promise).toBe(2)
    expect(slow.lines[0]).toMatchObject({ stage: 'enumeration', outcome: 'prerequisite_missing' })
  })

  it('rolling watchdog: 300 s without a frame is a hang; any valid frame resets it', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] })
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    await h.advance(299_000)
    w.emit(
      'message',
      h.frames('progress', 'enumeration', { portfolioId: null, stage: 'enumeration' })
    )
    await h.advance(299_000)
    expect(h.events.filter((e) => e.startsWith('worker:SIG'))).toEqual([])
    await h.advance(1_000)
    expect(h.events.filter((e) => e.startsWith('worker:SIG'))).toEqual(['worker:SIGTERM'])
    w.die(null, 'SIGTERM')
    expect(await h.promise).toBe(2)
    expect(h.lines[0]).toMatchObject({ stage: 'hang', outcome: 'interrupted', exitCode: 2 })
  })

  it('a signal latches first; a worker terminal that arrives afterwards is ignored (G6)', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] })
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    await h.flush()
    w.emit('message', h.frames('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    w.emit('message', h.frames('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }))
    h.signals.emit('SIGTERM', 'SIGTERM')
    await h.flush()
    w.emit('message', h.frames('portfolio_done', 'run', entry('me')))
    w.die(143, null)
    expect(await h.promise).toBe(2)
    expect(h.lines).toEqual([
      expect.objectContaining({
        stage: 'signal',
        outcome: 'interrupted',
        portfolios: [],
        interrupted: ['me'],
      }),
    ])
    expect(h.signals.listenerCount('SIGTERM')).toBe(0)
  })

  it('the ack cannot be queued: runner_bug with the provisional (empty) partition (G2)', async () => {
    const h = harness({
      argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'stranger'],
    })
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.connected = false
    w.emit('message', scopeFrame(h.frames, ['stranger'], [], ['stranger']))
    await h.flush()
    w.die(null, 'SIGTERM')
    expect(await h.promise).toBe(1)
    expect(h.lines[0]).toMatchObject({
      stage: 'runner_bug',
      blockers: [],
      detail: expect.stringMatching(/before the scope ack could be queued/u),
    })
  })

  it('the ack was queued but its send fails later: runner_bug keeps the committed partition (G2)', async () => {
    const h = harness({
      argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'stranger'],
    })
    const w = h.worker()
    w.sendError = new Error('channel closed')
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['stranger'], [], ['stranger']))
    await h.flush()
    w.die(null, 'SIGTERM')
    expect(await h.promise).toBe(1)
    expect(h.lines[0]).toMatchObject({
      stage: 'runner_bug',
      blockers: [{ portfolioId: 'stranger', outcome: 'portfolio_not_scoped' }],
    })
  })
  it('G9 --force-exit 2: one canary receipt, exit 2, the fork seam never called', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--force-exit', '2'] })
    await h.flush()
    // before awaiting: a run that fell through to the normal path would be waiting on a forked worker
    expect(h.children).toHaveLength(0)
    expect(await h.promise).toBe(2)
    expect(h.lines).toEqual([
      expect.objectContaining({
        runId: null,
        mode: 'shadow',
        stage: 'canary',
        outcome: 'forced_exit',
        exitCode: 2,
        detail: '--force-exit 2',
      }),
    ])
  })

  it('G9 --hang: nothing until a signal, then signal/interrupted/2 with runId null and no fork', async () => {
    const h = harness({ argv: ['--mode', 'promote', '--target-date', TARGET, '--hang'] })
    await h.flush()
    expect(h.lines).toEqual([])
    expect(h.children).toHaveLength(0)
    h.signals.emit('SIGTERM', 'SIGTERM')
    expect(await h.promise).toBe(2)
    expect(h.lines).toEqual([
      expect.objectContaining({
        runId: null,
        mode: 'promote',
        stage: 'signal',
        outcome: 'interrupted',
        exitCode: 2,
        blockers: [],
        portfolios: [],
        interrupted: [],
      }),
    ])
    expect(h.signals.listenerCount('SIGTERM')).toBe(0)
  })

  it('a terminal that arrives after the exit event still latches: the verdict waits for close', async () => {
    const h = harness({ argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] })
    const w = h.worker()
    w.emit('message', h.frames('auth_ready', 'auth', null))
    w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
    await h.flush()
    w.emit('message', h.frames('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }))
    w.emit('message', h.frames('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }))
    w.emit('message', h.frames('portfolio_done', 'run', entry('me')))
    const run = journal({ stage: 'run', outcome: 'up_to_date', portfolios: [entry('me')] })
    w.dieWithLateMessage(h.frames('terminal', 'run', run))
    expect(await h.promise).toBe(0)
    expect(h.lines).toEqual([run])
  })

  it.each([
    ['an invalid target', { argv: ['--mode', 'nope'] }, null],
    ['a synthetic auth terminal', {}, 'auth'],
    [
      'a worker run terminal that succeeded',
      { argv: ['--mode', 'shadow', '--target-date', TARGET, '--portfolio', 'me'] },
      'run',
    ],
  ])(
    'G10: %s that cannot be written exits 2 and keeps the receipt on stderr',
    async (_label, opts, kind) => {
      const h = harness({ ...opts, writeFails: true })
      if (kind === 'auth') {
        await h.advance(120_000)
        h.worker().die(null, 'SIGTERM')
      }
      if (kind === 'run') {
        const w = h.worker()
        w.emit('message', h.frames('auth_ready', 'auth', null))
        w.emit('message', scopeFrame(h.frames, ['me'], ['me'], []))
        await h.flush()
        w.emit(
          'message',
          h.frames('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' })
        )
        w.emit('message', h.frames('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }))
        w.emit('message', h.frames('portfolio_done', 'run', entry('me')))
        w.emit(
          'message',
          h.frames(
            'terminal',
            'run',
            journal({ stage: 'run', outcome: 'up_to_date', portfolios: [entry('me')] })
          )
        )
        await h.flush()
        w.die(0, null)
      }
      expect(await h.promise).toBe(2)
      expect(h.lines).toEqual([])
      expect(h.logs.join('\n')).toMatch(
        /journal write failed \(EPIPE: stdout closed\); receipt was: \{"schema":"hpi-journal-receipt-v1"/u
      )
    }
  )
})
