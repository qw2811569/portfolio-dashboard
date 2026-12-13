// @ts-check
// PR-HPI-3e · receipts (decision v28 §3.7 C): the journal receipt (stdout one line; closed (stage, outcome,
// exitCode) table; four-phase terminal partition), the GCS run receipt outer, the receipt `head` cell and the
// terminal head-readback verdict. The portfolio-entry grammar itself lives in the store (`assertPortfolioEntry`),
// so the GCS receipt, the journal receipt and the worker's `portfolio_done` frame are validated by one function.

import { isLocalVersion } from '../local-authority.js'
import { isTradingDay } from '../../../src/lib/market.js'
import { isCalendarDate } from '../jcs.js'
import {
  CLEAN_SUCCESS_OUTCOMES,
  OUTCOME_CLASSES,
  RUN_MODES,
  assertPortfolioEntry,
  assertRunReceipt,
  parseRunId,
  runIdFrom,
} from '../holdings-price-index-store.js'
import {
  HEAD_SEVEN,
  RunnerBug,
  dominates,
  predecessorOf,
  representativeOf,
} from './state-machine.js'

export const JOURNAL_SCHEMA = 'hpi-journal-receipt-v1'
export const JOURNAL_STAGES = Object.freeze([
  'target',
  'canary',
  'auth',
  'enumeration',
  'scope',
  'preflight',
  'run',
  'hang',
  'signal',
  'runner_bug',
])
export const BLOCKER_OUTCOMES = Object.freeze(['target_behind_head', 'portfolio_not_scoped'])
/** the closed `(stage, outcome, exitCode)` table; `run` is `<representative>/<class>` and is checked separately */
export const JOURNAL_TUPLES = Object.freeze([
  ['target', 'invalid_target', 1],
  ['auth', 'prerequisite_missing', 2],
  ['enumeration', 'prerequisite_missing', 2],
  ['scope', 'ok', 0],
  ['preflight', 'target_behind_head', 1],
  ['preflight', 'storage_unavailable', 2],
  ['hang', 'interrupted', 2],
  ['signal', 'interrupted', 2],
  ['runner_bug', 'runner_bug', 1],
  // G9: the live canary's fast form (`--force-exit 2`) — a receipt a reader can tell from a real failure
  ['canary', 'forced_exit', 2],
])
const SHA256_RE = /^[0-9a-f]{64}$/u
const VERSION_TOKEN_RE = /^[1-9][0-9]*$/u

export class JournalInvalid extends Error {
  constructor(detail) {
    super(`[hpi-runner] journal receipt invalid: ${detail}`)
    this.name = 'JournalInvalid'
    this.code = 'hpi_journal_invalid'
  }
}
const bytewise = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Roster grammar (§3.7 B / G7): what the registry may name, before scope. Weaker than the store's
 * `assertPortfolioId` on purpose — an id that can never be a storage key is still a roster member and is
 * reported as `portfolio_not_scoped`. The value must already be canonical: no trimming happens here.
 */
export function assertRosterPortfolioId(pid, label = 'portfolioId') {
  if (
    typeof pid !== 'string' ||
    !pid ||
    pid !== pid.trim() ||
    pid.includes('/') ||
    pid.includes('..')
  )
    throw new JournalInvalid(
      `${label} ${JSON.stringify(pid)} is not a roster id (non-empty, already trimmed, no /, no ..)`
    )
  return pid
}
function assertSortedUnique(values, label) {
  for (let i = 1; i < values.length; i += 1)
    if (!(values[i - 1] < values[i]))
      throw new JournalInvalid(
        `${label} must be strictly bytewise ascending and unique (${values[i - 1]} then ${values[i]})`
      )
}

/** the (stage, outcome) → exitCode of the closed table; `run` takes the representative's class */
export function journalExitCode(stage, outcome, portfolios = []) {
  if (stage === 'run') {
    const representative = representativeOf(portfolios)
    if (representative.outcome !== outcome)
      throw new JournalInvalid(
        `run outcome ${outcome} is not the representative ${representative.outcome}`
      )
    return representative.exitCode
  }
  const row = JOURNAL_TUPLES.find(([s, o]) => s === stage && o === outcome)
  if (!row) throw new JournalInvalid(`(${stage}, ${outcome}) is not in the closed table`)
  return row[2]
}

/**
 * Build the journal receipt (exact key order). `exitCode` is derived, never passed.
 * @param {{ runId: string | null, mode: 'shadow' | 'promote' | null, targetDate: string, stage: string, outcome: string, blockers?: Array<{ portfolioId: string, outcome: string }>, portfolios?: any[], interrupted?: string[], detail?: string | null }} input
 */
export function buildJournalReceipt({
  runId,
  mode,
  targetDate,
  stage,
  outcome,
  blockers = [],
  portfolios = [],
  interrupted = [],
  detail = null,
}) {
  const sortedBlockers = [...blockers].sort((a, b) => bytewise(a.portfolioId, b.portfolioId))
  const sortedPortfolios = [...portfolios].sort((a, b) => bytewise(a.portfolioId, b.portfolioId))
  const sortedInterrupted = [...interrupted].sort(bytewise)
  const receipt = {
    schema: JOURNAL_SCHEMA,
    runId,
    mode,
    targetDate,
    stage,
    exitCode: journalExitCode(stage, outcome, sortedPortfolios),
    outcome,
    blockers: sortedBlockers,
    portfolios: sortedPortfolios,
    interrupted: sortedInterrupted,
    detail,
  }
  return assertJournalReceipt(receipt)
}

const RUN_DETAIL_MAX = 500
/**
 * The journal `run` terminal's `detail` (#15, decision 2026-10-03): the reason of the representative — among the
 * portfolios with the representative's outcome AND class, the first by portfolioId that recorded a detail — as
 * `portfolioId: detail`. Null for a class-0 run, and null when none of those portfolios recorded a reason (a
 * cleanup-only failure is not given a borrowed cause). The GCS run receipt has no outer detail and is unchanged.
 * @param {Array<{ portfolioId: string, outcome: string, outcomeClass: number, detail?: string | null }>} portfolios
 * @returns {string | null}
 */
export function runTerminalDetail(portfolios) {
  const representative = representativeOf(portfolios)
  if (representative.exitCode === 0) return null
  const entry = [...portfolios]
    .sort((a, b) => bytewise(a.portfolioId, b.portfolioId))
    .find(
      (candidate) =>
        candidate.outcome === representative.outcome &&
        candidate.outcomeClass === representative.exitCode &&
        typeof candidate.detail === 'string' &&
        candidate.detail !== ''
    )
  return entry ? `${entry.portfolioId}: ${entry.detail}`.slice(0, RUN_DETAIL_MAX) : null
}

/**
 * Grammar + gates of a journal receipt. `targetLatched` says whether the supervisor has latched a runId
 * (the `runId === null ⇔ …` gate needs the phase, not just the bytes).
 */
export function assertJournalReceipt(value, { targetLatched = null } = {}) {
  const keys = [
    'schema',
    'runId',
    'mode',
    'targetDate',
    'stage',
    'exitCode',
    'outcome',
    'blockers',
    'portfolios',
    'interrupted',
    'detail',
  ]
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new JournalInvalid('receipt must be an object')
  const actual = Object.keys(value)
  if (actual.length !== keys.length || !keys.every((key, index) => actual[index] === key))
    throw new JournalInvalid(
      `keys must be exactly ${keys.join(',')} in order (got ${actual.join(',')})`
    )
  if (value.schema !== JOURNAL_SCHEMA) throw new JournalInvalid(`schema must be ${JOURNAL_SCHEMA}`)
  // mode null (G4): only while no target is latched (runId null) and only at target | signal | runner_bug —
  // the CLI named no valid mode, and a null never claims that a mode ran
  if (value.mode === null) {
    if (!['target', 'signal', 'runner_bug'].includes(value.stage) || value.runId !== null)
      throw new JournalInvalid(
        `mode null is only allowed before a target latched, at stage target | signal | runner_bug (stage ${value.stage})`
      )
  } else if (!RUN_MODES.includes(value.mode))
    throw new JournalInvalid(
      `mode must be ${RUN_MODES.join(' | ')} (or null before a target latched)`
    )
  if (typeof value.targetDate !== 'string') throw new JournalInvalid('targetDate must be a string')
  if (!JOURNAL_STAGES.includes(value.stage))
    throw new JournalInvalid(`stage must be ${JOURNAL_STAGES.join(' | ')}`)
  if (value.detail !== null && typeof value.detail !== 'string')
    throw new JournalInvalid('detail must be null or a string')
  if (
    !Array.isArray(value.blockers) ||
    !Array.isArray(value.portfolios) ||
    !Array.isArray(value.interrupted)
  )
    throw new JournalInvalid('blockers / portfolios / interrupted must be arrays')
  // runId gate
  const nullAllowed =
    value.stage === 'target' ||
    value.stage === 'canary' ||
    (['signal', 'runner_bug'].includes(value.stage) && targetLatched !== true)
  if (value.runId === null) {
    if (targetLatched === true) throw new JournalInvalid('runId null after the target latched')
    if (!nullAllowed)
      throw new JournalInvalid(
        `runId null is only allowed at stage target | canary, or signal | runner_bug before the target latched (stage ${value.stage})`
      )
  } else {
    if (value.stage === 'target' || value.stage === 'canary')
      throw new JournalInvalid(`stage ${value.stage} carries runId null`)
    const parsed = parseRunId(value.runId)
    if (!parsed) throw new JournalInvalid(`runId ${value.runId} is not the runId grammar`)
    if (parsed.targetDate !== value.targetDate)
      throw new JournalInvalid(`runId ${value.runId} does not name targetDate ${value.targetDate}`)
    if (!isCalendarDate(value.targetDate) || !isTradingDay(value.targetDate))
      throw new JournalInvalid(`targetDate ${value.targetDate} is not a trading day`)
  }
  if (value.stage === 'run') {
    const representative = representativeOf(value.portfolios)
    if (value.outcome !== representative.outcome || value.exitCode !== representative.exitCode)
      throw new JournalInvalid(
        `run terminal must carry the representative ${representative.outcome}/${representative.exitCode}`
      )
  } else if (
    !JOURNAL_TUPLES.some(
      ([s, o, c]) => s === value.stage && o === value.outcome && c === value.exitCode
    )
  )
    throw new JournalInvalid(
      `(${value.stage}, ${value.outcome}, ${value.exitCode}) is not in the closed table`
    )
  for (const [index, blocker] of value.blockers.entries()) {
    const bk = Object.keys(blocker ?? {})
    if (bk.length !== 2 || bk[0] !== 'portfolioId' || bk[1] !== 'outcome')
      throw new JournalInvalid(`blockers[${index}] must be { portfolioId, outcome }`)
    assertRosterPortfolioId(blocker.portfolioId, `blockers[${index}].portfolioId`)
    if (!BLOCKER_OUTCOMES.includes(blocker.outcome))
      throw new JournalInvalid(`blockers[${index}].outcome must be ${BLOCKER_OUTCOMES.join(' | ')}`)
  }
  for (const [index, entry] of value.portfolios.entries())
    assertPortfolioEntry(entry, { targetDate: value.targetDate, label: `portfolios[${index}]` })
  for (const [index, pid] of value.interrupted.entries())
    assertRosterPortfolioId(pid, `interrupted[${index}]`)
  const blockerIds = value.blockers.map((b) => b.portfolioId)
  const portfolioIds = value.portfolios.map((p) => p.portfolioId)
  assertSortedUnique(blockerIds, 'blockers[].portfolioId')
  assertSortedUnique(portfolioIds, 'portfolios[].portfolioId')
  assertSortedUnique(value.interrupted, 'interrupted[]')
  const all = [...blockerIds, ...portfolioIds, ...value.interrupted]
  if (new Set(all).size !== all.length)
    throw new JournalInvalid('blockers / portfolios / interrupted must be pairwise disjoint')
  return value
}

/**
 * The four-phase terminal partition (§3.7 C): which portfolio ids land in blockers / interrupted / portfolios
 * for a terminal at `stage`, given the supervisor's protocol state.
 * @param {{ phase: 'AWAIT_AUTH' | 'AWAIT_SCOPE' | 'AWAIT_PREFLIGHT' | 'RUNNING' | 'TERMINAL', scopeReady: boolean, scoped: string[], notScoped: string[], preflightDone: Map<string, 'ok' | 'behind'>, portfolioDone: Map<string, any>, stage: string, outcome: string }} state
 */
export function terminalPartition({
  phase,
  scopeReady,
  scoped,
  notScoped,
  preflightDone,
  portfolioDone,
  stage,
  outcome,
}) {
  const notScopedBlockers = notScoped.map((portfolioId) => ({
    portfolioId,
    outcome: 'portfolio_not_scoped',
  }))
  const behind = [...preflightDone.entries()]
    .filter(([, verdict]) => verdict === 'behind')
    .map(([portfolioId]) => ({ portfolioId, outcome: 'target_behind_head' }))
  const notDone = scoped.filter((pid) => !preflightDone.has(pid))
  if (!scopeReady) return { blockers: [], portfolios: [], interrupted: [] }
  if (phase === 'AWAIT_SCOPE')
    return { blockers: notScopedBlockers, portfolios: [], interrupted: [] }
  if (stage === 'preflight') {
    if (outcome === 'target_behind_head')
      return { blockers: [...notScopedBlockers, ...behind], portfolios: [], interrupted: [] }
    return { blockers: [...notScopedBlockers, ...behind], portfolios: [], interrupted: notDone }
  }
  if (phase === 'AWAIT_PREFLIGHT')
    return { blockers: [...notScopedBlockers, ...behind], portfolios: [], interrupted: notDone }
  if (stage === 'run') {
    if (portfolioDone.size !== scoped.length || scoped.some((pid) => !portfolioDone.has(pid)))
      throw new RunnerBug(
        `run terminal before every scoped portfolio reported (${portfolioDone.size}/${scoped.length})`
      )
    return {
      blockers: notScopedBlockers,
      portfolios: scoped.map((pid) => portfolioDone.get(pid)),
      interrupted: [],
    }
  }
  // RUNNING: hang | signal | runner_bug
  return {
    blockers: notScopedBlockers,
    portfolios: [...portfolioDone.values()],
    interrupted: scoped.filter((pid) => !portfolioDone.has(pid)),
  }
}

/** the GCS run receipt outer (`runs/{runId}.json`); exitCode derived from the entries */
export function buildRunReceipt({ targetDate, startedAt, finishedAt, mode, portfolios }) {
  const sorted = [...portfolios].sort((a, b) => bytewise(a.portfolioId, b.portfolioId))
  const receipt = {
    schemaVersion: 1,
    runId: runIdFrom(targetDate, startedAt),
    mode,
    targetDate,
    startedAt,
    finishedAt,
    exitCode: sorted.reduce((max, entry) => Math.max(max, entry.outcomeClass), 0),
    portfolios: sorted,
  }
  return assertRunReceipt(receipt)
}

/** the receipt `head` cell: virtual ⇒ token / date / hash all null */
export function headCell(head, versionToken) {
  if (!head) return null
  const token = versionToken === null || versionToken === undefined ? null : String(versionToken)
  if (token !== null && !VERSION_TOKEN_RE.test(token) && !isLocalVersion(token))
    throw new RunnerBug(`head cell token ${token} is not a GCS generation`)
  return {
    planHash: head.planHash,
    versionToken: token,
    latestObservationDate: head.latestObservationDate ?? null,
    latestRecordHash: head.latestRecordHash ?? null,
  }
}
export const basisOf = (head, versionToken) =>
  head
    ? {
        planHash: head.planHash,
        versionToken:
          versionToken === null || versionToken === undefined ? null : String(versionToken),
      }
    : null

/**
 * Terminal head-readback verdict (§3.7 C). `working` = the runner's last working head + token; `readback` is
 * the authoritative read result, `{ error }` when the read failed. `chainContainsWorking` is the caller's
 * bounded predecessor-chain check for a cross-plan readback (already resolved).
 * @returns {{ headReadback: 'verified' | 'advanced' | 'failed', outcome: string | null, detail: string | null, head: any }}
 */
export function headReadbackVerdict({ outcome, working, readback, chainContainsWorking = false }) {
  if (!CLEAN_SUCCESS_OUTCOMES.includes(outcome))
    return { headReadback: 'not_attempted', outcome: null, detail: null, head: working }
  if (readback.error) {
    const kind = readback.error.kind
    if (kind === 'timeout')
      return {
        headReadback: 'failed',
        outcome: 'storage_unavailable',
        detail: 'timeout',
        head: working,
      }
    return { headReadback: 'failed', outcome: 'runner_bug', detail: 'schema', head: working }
  }
  if (readback.payload === null)
    return {
      headReadback: 'failed',
      outcome: 'runner_bug',
      detail: 'head_absent_after_clean_success',
      head: working,
    }
  const stored = { head: readback.payload, versionToken: readback.versionToken }
  const fourEqual =
    stored.head.planHash === working.head.planHash &&
    String(stored.versionToken) === String(working.versionToken) &&
    stored.head.latestObservationDate === working.head.latestObservationDate &&
    stored.head.latestRecordHash === working.head.latestRecordHash
  if (fourEqual) return { headReadback: 'verified', outcome: null, detail: null, head: working }
  if (stored.head.planHash === working.head.planHash) {
    const sevenEqual = HEAD_SEVEN.every(
      (field) => JSON.stringify(stored.head[field]) === JSON.stringify(working.head[field])
    )
    if (sevenEqual || dominates(stored.head, working.head))
      return { headReadback: 'advanced', outcome: null, detail: null, head: stored }
    return { headReadback: 'failed', outcome: 'runner_bug', detail: 'not_dominating', head: stored }
  }
  if (chainContainsWorking)
    return { headReadback: 'advanced', outcome: null, detail: null, head: stored }
  return { headReadback: 'failed', outcome: 'runner_bug', detail: 'not_dominating', head: stored }
}

/** class of an outcome with the repair's cleanup class folded in (§3.7 C) */
export function outcomeClassWithRepair(outcome, repair) {
  return Math.max(OUTCOME_CLASSES[outcome], repair?.cleanupClass ?? 0)
}
/** walk a plan's predecessor chain (bounded) via `readPlanImpl(planHash) → plan | null`; true when `target` appears */
export async function chainContains(startPlan, target, readPlanImpl, bound = 64) {
  let current = startPlan
  for (let depth = 0; depth < bound && current; depth += 1) {
    const previous = predecessorOf(current)
    if (previous === null) return false
    if (previous === target) return true
    current = await readPlanImpl(previous)
  }
  return false
}
