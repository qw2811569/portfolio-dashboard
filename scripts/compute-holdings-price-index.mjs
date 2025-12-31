#!/usr/bin/env node
// @ts-check
// PR-HPI-3e · HPI runner supervisor (decision docs/decisions/2026-09-09-holdings-price-index.md §3.7 B / C / G).
//
// The supervisor does no I/O of its own. It validates the target, latches the runId, forks the worker
// (`api/_lib/hpi-runner/worker.js`, which does every read and write) and — when no `--portfolio` is given —
// a one-shot enumerator (same file, `--role enumerate`) whose roster is the supervisor-held input the
// worker's `scope_ready` must equal (G1). It checks every IPC frame against the five-state protocol, owns
// the auth / enumerator / rolling watchdogs and the terminal latch, tears its children down within bounded
// time, and is the only writer of stdout: exactly one line, the journal receipt.

import { fork as nodeFork } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { isIsoInstant } from '../api/_lib/holdings-price-index-record.js'
import {
  assertPortfolioEntry,
  assertScopedPortfolioId,
  runIdFrom,
} from '../api/_lib/holdings-price-index-store.js'
import {
  assertJournalReceipt,
  assertRosterPortfolioId,
  buildJournalReceipt,
  terminalPartition,
} from '../api/_lib/hpi-runner/receipt.js'
import { isCalendarDate } from '../api/_lib/jcs.js'
import { resolveMetricStoragePolicyId } from '../api/_lib/portfolio-policy.js'
import { formatTaipeiDate } from '../src/lib/datetime.js'
import { isTradingDay, resolveLastTradingDayKey } from '../src/lib/market.js'
import { isMainModule } from './lib/is-main-module.mjs'

/** §3.7 B / G1: every value is the decision's; tests shrink them only through `runSupervisor({ timings })` */
export const TIMINGS = Object.freeze({
  authWatchdogMs: 120_000,
  enumeratorWatchdogMs: 120_000,
  rollingWatchdogMs: 300_000,
  killAfterTermMs: 10_000,
  workerExitWaitMs: 10_000,
  killAfterLateTermMs: 5_000,
})

export const FRAME_SCHEMA = 'hpi-ipc-frame-v1'
export const ROSTER_SCHEMA = 'hpi-ipc-roster-v1'
export const CONTROL_SCHEMA = 'hpi-ipc-control-v1'
const FRAME_KEYS = ['schema', 'type', 'runId', 'seq', 'stage', 'at', 'payload']
const ROSTER_KEYS = ['schema', 'runId', 'roster', 'error']
const PROGRESS_STAGES = Object.freeze([
  'enumeration',
  'scope',
  'preflight',
  'pipeline',
  'head_read',
  'version_check',
  'revision_scan',
  'catch_up',
  'revision',
  'repair',
  'receipt',
])
const RUN_PROGRESS_STAGES = PROGRESS_STAGES.slice(3)
/** G3: the outer stage of every non-terminal frame type */
const FRAME_STAGE = Object.freeze({
  auth_ready: 'auth',
  scope_ready: 'scope',
  preflight_done: 'preflight',
  preflight_ok: 'preflight',
  portfolio_done: 'run',
})
const DETAIL_MAX = 200
const TERMINATING_SIGNALS = Object.freeze(['SIGTERM', 'SIGINT', 'SIGHUP'])
const WORKER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../api/_lib/hpi-runner/worker.js'
)

const bytewise = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const canonical = (value) => JSON.stringify(value)
/** G4: `<option>: missing`, or the raw value JSON-escaped, cut to 200 characters */
const optionDetail = (name, raw) =>
  `${name}: ${raw === undefined ? 'missing' : JSON.stringify(raw)}`.slice(0, DETAIL_MAX)
/** the calendar day before a YYYY-MM-DD key (UTC arithmetic on a date-only key, no time zone involved) */
const previousCalendarDay = (key) => {
  const cursor = new Date(`${key}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  return cursor.toISOString().slice(0, 10)
}

class Malformed extends Error {
  constructor(message) {
    super(message)
    this.name = 'Malformed'
  }
}
const fail = (message) => {
  throw new Malformed(message)
}

function assertExactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(`${label} must be an object`)
  const actual = Object.keys(value)
  if (actual.length !== keys.length || !keys.every((key, index) => actual[index] === key))
    fail(`${label} keys must be exactly ${keys.join(',')} in order (got ${actual.join(',')})`)
}
function assertSortedUniqueIds(values, label) {
  if (!Array.isArray(values)) fail(`${label} must be an array`)
  for (const [index, pid] of values.entries()) {
    try {
      assertRosterPortfolioId(pid, `${label}[${index}]`)
    } catch (error) {
      fail(error.message)
    }
    if (index > 0 && !(values[index - 1] < pid))
      fail(`${label} must be strictly bytewise ascending and unique`)
  }
}

// ---------- target (§3.7 B (1), G4) ----------

/**
 * Parse argv and validate the target. Pure: no I/O, no clock beyond the injected `now`.
 * @returns {{ ok: true, mode: 'shadow' | 'promote', targetDate: string, portfolio: string | null, canary: 'force-exit' | 'hang' | null } |
 *   { ok: false, mode: 'shadow' | 'promote' | null, targetDate: string, detail: string }}
 */
export function parseTarget(argv, { now = () => Date.now() } = {}) {
  /** @type {Record<string, string>} */
  const options = {}
  let hang = false
  let problem = null
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    if (name === '--hang') {
      // G9: a flag without a value
      if (hang) problem ??= optionDetail('--hang (repeated)', true)
      hang = true
      continue
    }
    if (!['--mode', '--portfolio', '--target-date', '--force-exit'].includes(name)) {
      problem ??= optionDetail('unknown argument', name)
      continue
    }
    const value = argv[index + 1]
    index += 1
    if (value === undefined) {
      problem ??= optionDetail(name, undefined)
      continue
    }
    if (Object.hasOwn(options, name)) problem ??= optionDetail(`${name} (repeated)`, value)
    options[name] = value
  }
  const rawMode = options['--mode']
  const mode = rawMode === 'shadow' || rawMode === 'promote' ? rawMode : null
  if (mode === null) problem ??= optionDetail('--mode', rawMode)
  // G8: the default is the last trading day strictly before today in Asia/Taipei — the 03:30 timer runs
  // before today's close exists (collect-close seals it at 22:00), and a target without evidence would be
  // written as a holdings_missing tombstone. An explicit date after today can never have evidence.
  const todayTaipei = formatTaipeiDate(new Date(now()))
  const targetDate = Object.hasOwn(options, '--target-date')
    ? options['--target-date']
    : resolveLastTradingDayKey(previousCalendarDay(todayTaipei))
  if (!isCalendarDate(targetDate) || !isTradingDay(targetDate) || targetDate > todayTaipei)
    problem ??= optionDetail('--target-date', targetDate)
  let portfolio = null
  if (Object.hasOwn(options, '--portfolio')) {
    try {
      portfolio = assertRosterPortfolioId(options['--portfolio'], '--portfolio')
    } catch {
      problem ??= optionDetail('--portfolio', options['--portfolio'])
    }
  }
  // G9: the live canary's two forms — exclusive, never with --portfolio, --force-exit only with the value 2
  const forceExit = Object.hasOwn(options, '--force-exit')
  if (forceExit && options['--force-exit'] !== '2')
    problem ??= optionDetail('--force-exit', options['--force-exit'])
  if (forceExit && hang) problem ??= '--force-exit / --hang: exclusive'
  if ((forceExit || hang) && Object.hasOwn(options, '--portfolio'))
    problem ??= '--portfolio: not allowed with --force-exit / --hang'
  /** @type {'force-exit' | 'hang' | null} */
  const canary = forceExit ? 'force-exit' : hang ? 'hang' : null
  if (problem !== null) return { ok: false, mode, targetDate: String(targetDate), detail: problem }
  return {
    ok: true,
    mode: /** @type {'shadow' | 'promote'} */ (mode),
    targetDate,
    portfolio,
    canary,
  }
}

// ---------- protocol (§3.7 B five states, G2 scope ack, G3 frame outer) ----------

/**
 * The supervisor's protocol state. `accept(frame)` validates one worker frame and returns what the
 * orchestration must do next; any violation throws `Malformed`. Pure: it never touches a child.
 */
export function createProtocol({
  runId,
  mode,
  targetDate,
  resolvePolicyId = resolveMetricStoragePolicyId,
}) {
  const state = {
    /** @type {'AWAIT_AUTH' | 'AWAIT_SCOPE' | 'AWAIT_PREFLIGHT' | 'RUNNING' | 'TERMINAL'} */
    phase: 'AWAIT_AUTH',
    seq: 0,
    /** a scope_ready waiting for the supervisor-held roster; not yet effective (G2) */
    /** @type {{ roster: string[], scoped: string[], notScoped: string[] } | null} */ pendingScope:
      null,
    /** true only once the ack is sent (G2: effective from that moment) */
    scopeReady: false,
    /** @type {string[]} */ scoped: [],
    /** @type {string[]} */ notScoped: [],
    /** @type {Map<string, 'ok' | 'behind'>} */ preflightDone: new Map(),
    /** @type {Map<string, any>} */ portfolioDone: new Map(),
  }

  function partitionFor(stage, outcome) {
    return terminalPartition({
      phase: state.phase === 'TERMINAL' ? 'RUNNING' : state.phase,
      scopeReady: state.scopeReady,
      scoped: state.scoped,
      notScoped: state.notScoped,
      preflightDone: state.preflightDone,
      portfolioDone: state.portfolioDone,
      stage,
      outcome,
    })
  }

  /** the receipt of a supervisor cause (auth / enumeration / hang / signal / runner_bug) in the current phase */
  function synthetic(stage, detail) {
    const outcome =
      stage === 'hang' || stage === 'signal'
        ? 'interrupted'
        : stage === 'runner_bug'
          ? 'runner_bug'
          : 'prerequisite_missing'
    const partition =
      stage === 'auth' || stage === 'enumeration' ? null : partitionFor(stage, outcome)
    return buildJournalReceipt({
      runId,
      mode,
      targetDate,
      stage,
      outcome,
      blockers: partition?.blockers ?? [],
      portfolios: partition?.portfolios ?? [],
      interrupted: partition?.interrupted ?? [],
      detail: detail === null ? null : String(detail).slice(0, DETAIL_MAX),
    })
  }

  function terminalStagesAllowed() {
    if (state.phase === 'AWAIT_AUTH') return ['auth', 'runner_bug']
    if (state.phase === 'AWAIT_SCOPE') {
      if (state.pendingScope) return []
      if (state.scopeReady) return ['scope', 'runner_bug']
      return ['enumeration', 'runner_bug']
    }
    if (state.phase === 'AWAIT_PREFLIGHT') return ['preflight', 'runner_bug']
    if (state.phase === 'RUNNING') return ['run', 'runner_bug']
    return []
  }

  function acceptTerminal(frame) {
    const receipt = frame.payload
    try {
      assertJournalReceipt(receipt, { targetLatched: true })
    } catch (error) {
      fail(`terminal payload: ${error.message}`)
    }
    if (receipt.runId !== runId) fail('terminal payload runId differs from the latched runId')
    if (receipt.stage !== frame.stage) fail('terminal outer stage differs from payload.stage')
    if (receipt.mode !== mode || receipt.targetDate !== targetDate)
      fail('terminal payload mode / targetDate differ from the supervisor target')
    if (!terminalStagesAllowed().includes(receipt.stage))
      fail(`terminal stage ${receipt.stage} is not legal in ${state.phase}`)
    if (receipt.stage === 'preflight' && receipt.outcome === 'target_behind_head') {
      const all = state.scoped.every((pid) => state.preflightDone.has(pid))
      const anyBehind = [...state.preflightDone.values()].includes('behind')
      if (!all || !anyBehind)
        fail(
          'preflight target_behind_head before every scoped head was checked, or with none behind'
        )
    }
    if (receipt.stage === 'scope' && state.scoped.length !== 0)
      fail('scope terminal with a non-empty scoped set')
    let expected
    try {
      expected = partitionFor(receipt.stage, receipt.outcome)
    } catch (error) {
      fail(`terminal partition: ${error.message}`)
    }
    const sortIds = (list) => [...list].sort(bytewise)
    const sortBy = (list) => [...list].sort((a, b) => bytewise(a.portfolioId, b.portfolioId))
    if (
      canonical(sortBy(expected.blockers)) !== canonical(receipt.blockers) ||
      canonical(sortBy(expected.portfolios)) !== canonical(receipt.portfolios) ||
      canonical(sortIds(expected.interrupted)) !== canonical(receipt.interrupted)
    )
      fail(`terminal blockers / portfolios / interrupted differ from the ${state.phase} partition`)
    state.phase = 'TERMINAL'
    return { kind: 'terminal', receipt }
  }

  function accept(frame) {
    if (state.phase === 'TERMINAL') return { kind: 'ignored' }
    assertExactKeys(frame, FRAME_KEYS, 'frame')
    if (frame.schema !== FRAME_SCHEMA) fail(`frame schema must be ${FRAME_SCHEMA}`)
    if (frame.runId !== runId) fail('frame runId differs from the latched runId')
    if (!Number.isSafeInteger(frame.seq) || frame.seq !== state.seq + 1)
      fail(`frame seq must be ${state.seq + 1} (got ${canonical(frame.seq)})`)
    if (!isIsoInstant(frame.at)) fail('frame at must be Date#toISOString() bytes')
    if (state.pendingScope) fail(`${frame.type} before the scope was accepted`)
    const { type, stage, payload } = frame
    if (type !== 'terminal' && type !== 'progress' && FRAME_STAGE[type] === undefined)
      fail(`unknown frame type ${canonical(type)}`)
    if (FRAME_STAGE[type] !== undefined && stage !== FRAME_STAGE[type])
      fail(`${type} stage must be ${FRAME_STAGE[type]}`)
    state.seq = frame.seq

    if (type === 'terminal') return acceptTerminal(frame)

    if (type === 'progress') {
      assertExactKeys(payload, ['portfolioId', 'stage'], 'progress payload')
      if (payload.stage !== stage) fail('progress payload.stage differs from the outer stage')
      if (!PROGRESS_STAGES.includes(stage)) fail(`progress stage ${canonical(stage)} is not legal`)
      if (state.phase === 'AWAIT_SCOPE') {
        if (
          state.scopeReady ||
          !['enumeration', 'scope'].includes(stage) ||
          payload.portfolioId !== null
        )
          fail('AWAIT_SCOPE progress must be enumeration | scope with portfolioId null')
      } else if (state.phase === 'AWAIT_PREFLIGHT') {
        if (stage !== 'preflight' || !state.scoped.includes(payload.portfolioId))
          fail('AWAIT_PREFLIGHT progress must be preflight for a scoped portfolio')
      } else if (state.phase === 'RUNNING') {
        if (!RUN_PROGRESS_STAGES.includes(stage) || !state.scoped.includes(payload.portfolioId))
          fail('RUNNING progress must name a scoped portfolio and a run stage')
      } else fail(`progress is not legal in ${state.phase}`)
      return { kind: 'ok' }
    }

    if (type === 'auth_ready') {
      if (state.phase !== 'AWAIT_AUTH') fail('auth_ready is legal only once, in AWAIT_AUTH')
      if (payload !== null) fail('auth_ready payload must be null')
      state.phase = 'AWAIT_SCOPE'
      return { kind: 'auth_ready' }
    }

    if (type === 'scope_ready') {
      if (state.phase !== 'AWAIT_SCOPE' || state.scopeReady)
        fail('scope_ready is legal only once, in AWAIT_SCOPE')
      assertExactKeys(payload, ['roster', 'scoped', 'notScoped'], 'scope_ready payload')
      assertSortedUniqueIds(payload.roster, 'scope_ready.roster')
      assertSortedUniqueIds(payload.scoped, 'scope_ready.scoped')
      assertSortedUniqueIds(payload.notScoped, 'scope_ready.notScoped')
      const union = [...payload.scoped, ...payload.notScoped].sort(bytewise)
      if (new Set(union).size !== union.length) fail('scope_ready scoped ∩ notScoped must be empty')
      if (canonical(union) !== canonical(payload.roster))
        fail('scope_ready scoped ∪ notScoped must equal roster')
      state.pendingScope = {
        roster: payload.roster,
        scoped: payload.scoped,
        notScoped: payload.notScoped,
      }
      return { kind: 'scope_pending' }
    }

    if (type === 'preflight_done') {
      if (state.phase !== 'AWAIT_PREFLIGHT') fail('preflight_done is legal only in AWAIT_PREFLIGHT')
      assertExactKeys(payload, ['portfolioId', 'verdict'], 'preflight_done payload')
      if (!state.scoped.includes(payload.portfolioId))
        fail('preflight_done for a portfolio outside scope')
      if (state.preflightDone.has(payload.portfolioId))
        fail('preflight_done twice for one portfolio')
      if (!['ok', 'behind'].includes(payload.verdict))
        fail('preflight_done verdict must be ok | behind')
      state.preflightDone.set(payload.portfolioId, payload.verdict)
      return { kind: 'ok' }
    }

    if (type === 'preflight_ok') {
      if (state.phase !== 'AWAIT_PREFLIGHT') fail('preflight_ok is legal only in AWAIT_PREFLIGHT')
      assertExactKeys(payload, ['checked', 'blockers'], 'preflight_ok payload')
      if (!Array.isArray(payload.blockers) || payload.blockers.length !== 0)
        fail('preflight_ok blockers must be []')
      if (canonical(payload.checked) !== canonical(state.scoped))
        fail('preflight_ok checked must equal the scoped set')
      if (
        state.preflightDone.size !== state.scoped.length ||
        [...state.preflightDone.values()].some((verdict) => verdict !== 'ok')
      )
        fail('preflight_ok before every scoped head was checked ok')
      state.phase = 'RUNNING'
      return { kind: 'ok' }
    }

    // portfolio_done
    if (state.phase !== 'RUNNING') fail('portfolio_done is legal only in RUNNING')
    try {
      assertPortfolioEntry(payload, { targetDate, label: 'portfolio_done' })
    } catch (error) {
      fail(`portfolio_done payload: ${error.message}`)
    }
    if (!state.scoped.includes(payload.portfolioId))
      fail('portfolio_done for a portfolio outside scope')
    if (state.portfolioDone.has(payload.portfolioId)) fail('portfolio_done twice for one portfolio')
    state.portfolioDone.set(payload.portfolioId, payload)
    return { kind: 'ok' }
  }

  /**
   * G1 / G2: compare the pending scope with the supervisor-held roster and re-check both halves with the
   * pure resolver. Returns the ack to send and commits nothing; throws `Malformed` when they disagree.
   */
  function checkScope(heldRoster) {
    const pending = state.pendingScope
    if (!pending) fail('no scope_ready is waiting')
    if (canonical(pending.roster) !== canonical(heldRoster))
      fail('scope_ready.roster differs from the supervisor-held roster')
    for (const pid of pending.scoped) {
      try {
        assertScopedPortfolioId(pid, { resolvePolicyIdImpl: resolvePolicyId })
      } catch (error) {
        fail(`scoped ${pid}: ${error.message}`)
      }
    }
    for (const pid of pending.notScoped)
      if (resolvePolicyId(pid)) fail(`notScoped ${pid} maps to a policy id`)
    return { schema: CONTROL_SCHEMA, type: 'scope_accepted', runId }
  }

  /** G2: the ack is in the IPC queue — from this moment the scope is effective for every partition */
  function commitScope() {
    const pending = state.pendingScope
    if (!pending) fail('no scope_ready is waiting')
    state.pendingScope = null
    state.scoped = pending.scoped
    state.notScoped = pending.notScoped
    state.scopeReady = true
    if (state.scoped.length !== 0) state.phase = 'AWAIT_PREFLIGHT'
  }

  return {
    accept,
    checkScope,
    commitScope,
    synthetic,
    get phase() {
      return state.phase
    },
    get scopePending() {
      return state.pendingScope !== null
    },
  }
}

/** G1: the enumerator's one-shot roster frame */
export function parseRosterFrame(frame, runId) {
  assertExactKeys(frame, ROSTER_KEYS, 'roster frame')
  if (frame.schema !== ROSTER_SCHEMA) fail(`roster frame schema must be ${ROSTER_SCHEMA}`)
  if (frame.runId !== runId) fail('roster frame runId differs from the latched runId')
  if (frame.roster === null) {
    if (typeof frame.error !== 'string' || !frame.error)
      fail('roster frame with roster null must carry an error string')
    return { roster: null, error: frame.error }
  }
  if (frame.error !== null) fail('roster frame with a roster must carry error null')
  assertSortedUniqueIds(frame.roster, 'roster frame roster')
  return { roster: frame.roster, error: null }
}

// ---------- orchestration ----------

/**
 * Run one invocation. Resolves to the exit code only after the journal line is written and every child
 * is reaped. Every seam is injectable; the CLI below passes none, so production runs the decision values.
 */
export async function runSupervisor({
  argv = process.argv.slice(2),
  now = () => Date.now(),
  fork = nodeFork,
  workerPath = WORKER_PATH,
  timers = { setTimeout, clearTimeout },
  timings = TIMINGS,
  signals = process,
  writeLine = (line) =>
    new Promise((resolve, reject) =>
      process.stdout.write(`${line}\n`, (error) => (error ? reject(error) : resolve(undefined)))
    ),
  log = (line) => process.stderr.write(`[hpi-supervisor] ${line}\n`),
  resolvePolicyId = resolveMetricStoragePolicyId,
  /** test seam: told the type of every frame the protocol accepted, and `scope_accepted` on commit */
  onAccept = (_type) => {},
} = {}) {
  /**
   * Write the one journal line. G10: a receipt that cannot be written is never a success — stderr gets the
   * reason and the receipt, and the exit is 2 whatever the receipt said. A retry resumes the core data from
   * the authoritative store (create-only, CAS, readback); it is not a no-op — another run receipt and the
   * alerts may repeat under the new runId. Start-limit plus OnFailure end a stdout that stays broken.
   */
  async function emit(receipt) {
    const line = JSON.stringify(receipt)
    try {
      await writeLine(line)
      return receipt.exitCode
    } catch (error) {
      log(`journal write failed (${error?.message ?? error}); receipt was: ${line}`)
      return 2
    }
  }

  const target = parseTarget(argv, { now })
  if (!target.ok)
    return emit(
      buildJournalReceipt({
        runId: null,
        mode: target.mode,
        targetDate: target.targetDate,
        stage: 'target',
        outcome: 'invalid_target',
        detail: target.detail,
      })
    )

  const { mode, targetDate, portfolio, canary } = target
  // G9 fast form: no fork, no I/O, one canary receipt, exit 2 (systemd restarts it until start-limit-hit)
  if (canary === 'force-exit')
    return emit(
      buildJournalReceipt({
        runId: null,
        mode,
        targetDate,
        stage: 'canary',
        outcome: 'forced_exit',
        detail: '--force-exit 2',
      })
    )
  // G9 hang form: no runId, no fork, no I/O; only a signal ends it (systemd's start timeout TERMs us)
  if (canary === 'hang') {
    const signal = await new Promise((resolve) => {
      const keepAlive = setInterval(() => {}, 1 << 30)
      const onHangSignal = (name) => {
        clearInterval(keepAlive)
        for (const each of TERMINATING_SIGNALS) signals.removeListener(each, onHangSignal)
        resolve(name)
      }
      for (const each of TERMINATING_SIGNALS) signals.on(each, onHangSignal)
      // readiness for whoever stops us: from here a signal gets the receipt, before this it would not
      log('--hang: waiting for SIGTERM | SIGINT | SIGHUP')
    })
    return emit(
      buildJournalReceipt({
        runId: null,
        mode,
        targetDate,
        stage: 'signal',
        outcome: 'interrupted',
        detail: `--hang ended by ${signal}`,
      })
    )
  }

  const startedAt = new Date(now()).toISOString()
  const runId = runIdFrom(targetDate, startedAt)
  const protocol = createProtocol({ runId, mode, targetDate, resolvePolicyId })
  const childArgs = [
    '--run-id',
    runId,
    '--started-at',
    startedAt,
    '--mode',
    mode,
    '--target-date',
    targetDate,
  ]

  /** @type {any} */ let latched = null
  let resolveDone = (_code) => {}
  /** @type {Promise<number>} */
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  /** @type {Record<string, any>} */
  const watchdogs = {}
  const disarm = (name) => {
    if (watchdogs[name]) timers.clearTimeout(watchdogs[name])
    delete watchdogs[name]
  }
  const arm = (name, ms, cause, detail) => {
    disarm(name)
    watchdogs[name] = timers.setTimeout(() => latchCause(cause, detail), ms)
  }

  /** @type {{ worker: any, enumerator: any }} */
  const children = { worker: null, enumerator: null }
  const exited = new Map()
  const exitWaiters = new Map()
  const waitExit = (child, ms) =>
    new Promise((resolve) => {
      if (!child || exited.has(child)) return resolve(true)
      const handle = timers.setTimeout(() => resolve(false), ms)
      exitWaiters.set(child, [
        ...(exitWaiters.get(child) ?? []),
        () => {
          timers.clearTimeout(handle)
          resolve(true)
        },
      ])
    })
  const send = (child, signal) => {
    if (child && !exited.has(child)) {
      try {
        child.kill(signal)
      } catch (error) {
        log(`kill ${signal}: ${error?.message ?? error}`)
      }
    }
  }
  /** TERM → wait → KILL → reap, for every child still alive */
  async function reapAll(graceMs) {
    const alive = [children.worker, children.enumerator].filter((c) => c && !exited.has(c))
    for (const child of alive) send(child, 'SIGTERM')
    const gone = await Promise.all(alive.map((child) => waitExit(child, graceMs)))
    const stubborn = alive.filter((_, index) => !gone[index])
    for (const child of stubborn) send(child, 'SIGKILL')
    // SIGKILL cannot be refused; the exit event is the reap. Bound it anyway so a lost event cannot hang us.
    await Promise.all(stubborn.map((child) => waitExit(child, graceMs)))
  }

  async function finish(receipt, { workerTerminal }) {
    for (const name of Object.keys(watchdogs)) disarm(name)
    for (const signal of TERMINATING_SIGNALS) signals.removeListener(signal, onSignal)
    let code
    if (workerTerminal) {
      // §3.7 B: write → let the worker leave by itself (≤10 s) → TERM → 5 s → KILL → reap → exit code
      code = await emit(receipt)
      const workerGone = await waitExit(children.worker, timings.workerExitWaitMs)
      if (!workerGone) {
        send(children.worker, 'SIGTERM')
        if (!(await waitExit(children.worker, timings.killAfterLateTermMs))) {
          send(children.worker, 'SIGKILL')
          await waitExit(children.worker, timings.killAfterLateTermMs)
        }
      }
      await reapAll(timings.killAfterTermMs)
    } else {
      // a supervisor cause: TERM now → 10 s → KILL → reap → only then the synthetic terminal
      await reapAll(timings.killAfterTermMs)
      code = await emit(receipt)
    }
    resolveDone(code)
  }

  function latchReceipt(receipt, workerTerminal) {
    if (latched) return
    latched = receipt
    finish(receipt, { workerTerminal }).catch((error) => {
      // not knowing whether the journal line went out is not a success (G10)
      log(`finish failed: ${error?.message ?? error}; receipt was: ${JSON.stringify(receipt)}`)
      resolveDone(2)
    })
  }
  function latchCause(stage, detail = null) {
    if (latched) return
    let receipt
    try {
      receipt = protocol.synthetic(stage, detail)
    } catch (error) {
      // a partition the protocol cannot build is itself a runner bug; fall back to the phase-free row
      receipt = buildJournalReceipt({
        runId,
        mode,
        targetDate,
        stage: 'runner_bug',
        outcome: 'runner_bug',
        detail: `synthetic ${stage}: ${error?.message ?? error}`.slice(0, DETAIL_MAX),
      })
    }
    latchReceipt(receipt, false)
  }

  /** @type {string[] | null} */
  let heldRoster = portfolio === null ? null : [portfolio]
  function tryAcceptScope() {
    if (latched || !protocol.scopePending || heldRoster === null) return
    let ack
    try {
      ack = protocol.checkScope(heldRoster)
    } catch (error) {
      latchCause('runner_bug', error?.message ?? error)
      return
    }
    // G2: a send that cannot even be queued leaves the scope provisional (partition: three empty arrays);
    // once it is queued the scope is committed, and a later async send error does not roll it back
    const worker = children.worker
    if (!worker.connected) {
      latchCause('runner_bug', 'IPC channel closed before the scope ack could be queued')
      return
    }
    try {
      worker.send(ack, (error) => {
        if (error) latchCause('runner_bug', `scope ack send failed: ${error?.message ?? error}`)
      })
    } catch (error) {
      latchCause('runner_bug', `scope ack send failed: ${error?.message ?? error}`)
      return
    }
    protocol.commitScope()
    onAccept('scope_accepted')
  }

  function onWorkerMessage(frame) {
    if (latched) return
    let result
    try {
      result = protocol.accept(frame)
    } catch (error) {
      latchCause('runner_bug', `malformed frame: ${error?.message ?? error}`)
      return
    }
    if (result.kind === 'ignored') return
    onAccept(frame.type)
    if (result.kind === 'terminal') {
      latchReceipt(result.receipt, true)
      return
    }
    // any schema-valid frame resets the rolling watchdog; auth_ready is the one that switches to it
    if (result.kind === 'auth_ready') {
      disarm('auth')
      if (portfolio === null) startEnumerator()
    }
    arm('rolling', timings.rollingWatchdogMs, 'hang', 'no frame within the rolling window')
    if (result.kind === 'scope_pending') tryAcceptScope()
  }

  function startEnumerator() {
    const child = fork(workerPath, ['--role', 'enumerate', ...childArgs], {
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      serialization: 'json',
    })
    children.enumerator = child
    child.stdout?.on('data', (chunk) => process.stderr.write(chunk))
    let reported = false
    arm(
      'enumerator',
      timings.enumeratorWatchdogMs,
      'enumeration',
      'enumerator did not report in time'
    )
    child.on('message', (frame) => {
      if (latched) return
      if (reported) {
        latchCause('runner_bug', 'enumerator sent a second frame')
        return
      }
      reported = true
      disarm('enumerator')
      let parsed
      try {
        parsed = parseRosterFrame(frame, runId)
      } catch (error) {
        latchCause('runner_bug', `malformed roster frame: ${error?.message ?? error}`)
        return
      }
      if (parsed.error !== null) {
        latchCause('enumeration', parsed.error)
        return
      }
      heldRoster = parsed.roster
      tryAcceptScope()
    })
    child.on('exit', () => onChildExit(child))
    // 'close' (not 'exit'): every IPC message the child flushed has been read by then
    child.on('close', (code, signal) => {
      if (!reported)
        latchCause(
          'runner_bug',
          `enumerator exited (code ${code}, signal ${signal}) without a roster`
        )
    })
    child.on('error', (error) => latchCause('runner_bug', `enumerator: ${error?.message ?? error}`))
  }

  function onChildExit(child) {
    exited.set(child, true)
    for (const wake of exitWaiters.get(child) ?? []) wake()
    exitWaiters.delete(child)
  }

  function onSignal(signal) {
    latchCause('signal', `supervisor received ${signal}`)
  }
  for (const signal of TERMINATING_SIGNALS) signals.on(signal, onSignal)

  const worker = fork(
    workerPath,
    portfolio === null ? childArgs : [...childArgs, '--portfolio', portfolio],
    {
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      serialization: 'json',
    }
  )
  children.worker = worker
  worker.stdout?.on('data', (chunk) => process.stderr.write(chunk))
  arm('auth', timings.authWatchdogMs, 'auth', 'no auth_ready within the auth window')
  worker.on('message', onWorkerMessage)
  worker.on('exit', () => onChildExit(worker))
  // 'close' (not 'exit'): every IPC message the worker flushed has been read by then, so a terminal sent
  // just before a natural exit latches first. A worker that calls process.exit() can lose its last frames
  // (witnessed: 3 × 200 KB sends then process.exit(0) → 0 of 3 delivered) — the worker never force-exits.
  worker.on('close', (code, signal) =>
    latchCause('runner_bug', `worker exited (code ${code}, signal ${signal}) without a terminal`)
  )
  worker.on('error', (error) => latchCause('runner_bug', `worker: ${error?.message ?? error}`))

  return done
}

if (isMainModule(import.meta.url)) {
  runSupervisor().then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`[hpi-supervisor] unexpected failure: ${error?.stack ?? error}\n`)
      process.exitCode = 1
    }
  )
}
