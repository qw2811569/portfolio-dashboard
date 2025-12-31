// @ts-check
// PR-HPI-3e · pure decisions of the runner (decision v28 §3.7 A / C). No I/O here: the orchestrator
// (runner.js) feeds authoritative snapshots in and executes the commands these helpers hand back, then
// feeds the next snapshot in again (re-read after every CAS conflict, never a precomputed workflow).

import { ABANDON_REASONS, OUTCOME_CLASSES } from '../holdings-price-index-store.js'

export class RunnerBug extends Error {
  constructor(message) {
    super(`[hpi-runner] runner bug: ${message}`)
    this.name = 'RunnerBug'
    this.outcome = 'runner_bug'
  }
}

export const HEAD_SEVEN = Object.freeze([
  'latestObservationDate',
  'latestRecordKind',
  'latestRecordHash',
  'seriesId',
  'seriesStartDate',
  'previousSeriesCount',
  'stalePending',
])
const HEAD_SIX = HEAD_SEVEN.slice(0, 6)

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** the direct predecessor of a plan (revision or version upgrade), null for an initial generation */
export function predecessorOf(plan) {
  return plan?.revisionOf?.oldPlanHash ?? plan?.supersedes?.oldPlanHash ?? null
}

/**
 * I2 — classify a head write. `previous` is the exact pre-CAS head (null = virtual, i.e. a create),
 * `next` the desired head, `desiredPlan` the plan `next` points at, `markerBound` whether the authoritative
 * stale marker for a mark_stale exists and re-hashes to its newPlanHash.
 * @returns {'create' | 'extend' | 'mark_stale' | 'switch'}
 */
export function classifyHeadEdge({ previous, next, desiredPlan, markerBound = false }) {
  if (previous === null) {
    if (next.stalePending !== false)
      throw new RunnerBug('a virtual-head create must not mark stale')
    return 'create'
  }
  if (previous.planHash === next.planHash) {
    const sixEqual = HEAD_SIX.every((field) => same(previous[field], next[field]))
    if (sixEqual && previous.stalePending === false && next.stalePending === true) {
      if (!markerBound)
        throw new RunnerBug('mark_stale without an authoritative bound stale marker')
      return 'mark_stale'
    }
    if (
      previous.stalePending === next.stalePending &&
      next.latestObservationDate > previous.latestObservationDate
    )
      return 'extend'
    throw new RunnerBug(
      `same-plan head edge is neither an extension nor a mark_stale (${previous.latestObservationDate} → ${next.latestObservationDate}, stalePending ${previous.stalePending} → ${next.stalePending})`
    )
  }
  if (!desiredPlan || desiredPlan.planHash !== next.planHash)
    throw new RunnerBug('switch without the desired plan')
  if (predecessorOf(desiredPlan) !== previous.planHash)
    throw new RunnerBug(
      `switch to ${next.planHash} whose predecessor ${predecessorOf(desiredPlan)} is not the current head ${previous.planHash}`
    )
  if (next.stalePending !== false) throw new RunnerBug('a switch writes stalePending:false')
  return 'switch'
}

/**
 * The stale-marker locator (§3.7 A). `markers` = every authoritative marker under generations/G/stale/{root}-*-*
 * with its plan readback status (`null` when the plan does not exist yet).
 * @param {{ markers: Array<{ scanDigest: string, attempt: number, planStatus: null | 'active' | 'done' | 'abandoned', marker: any }>, currentDigest: string }} input
 * @returns {{ kind: 'create', attempt: number } | { kind: 'reuse', attempt: number, marker: any, planStatus: 'active' | null }}
 */
export function resolveLocator({ markers, currentDigest }) {
  const M = markers.reduce((max, entry) => Math.max(max, entry.attempt), 0)
  if (M === 0) return { kind: 'create', attempt: 1 }
  const top = markers.filter((entry) => entry.attempt === M)
  const current = top.filter((entry) => entry.scanDigest === currentDigest)
  if (current.length > 1)
    throw new RunnerBug(`two markers with digest ${currentDigest} at attempt ${M}`)
  let needsIncrement = current.length === 0
  if (current.length === 1) {
    const { planStatus, marker } = current[0]
    if (planStatus === 'done')
      throw new RunnerBug(
        `revision plan ${marker.newPlanHash} is done while its generation is still the head`
      )
    if (planStatus === 'abandoned') needsIncrement = true
    else return { kind: 'reuse', attempt: M, marker, planStatus }
  }
  if (needsIncrement && M === Number.MAX_SAFE_INTEGER)
    throw new RunnerBug('revision attempt would exceed Number.MAX_SAFE_INTEGER')
  return { kind: 'create', attempt: M + 1 }
}

/**
 * Ambiguous head CAS (deadline hit): decide from the authoritative readback whether the desired write
 * linearised. `pre` is the exact pre-CAS payload (null = virtual), `expectedToken` the token the CAS used.
 * @returns {'committed' | 'unknown' | 'restart'}
 */
export function ambiguousHeadCasVerdict({ desired, pre, expectedToken, readback }) {
  const payload = readback?.payload ?? null
  const token = readback?.versionToken ?? null
  if (payload === null) return pre === null && token === null ? 'unknown' : 'restart'
  const tokenMoved = String(token) !== String(expectedToken ?? '')
  if (tokenMoved && same(payload, desired)) return 'committed'
  if (tokenMoved && payload.planHash === desired.planHash && dominates(payload, desired))
    return 'committed'
  if (!tokenMoved && pre !== null && same(payload, pre)) return 'unknown'
  return 'restart'
}
/** the same-plan seven-field dominance: `later` is a monotone successor of `earlier` */
export function dominates(later, earlier) {
  if (later.planHash !== earlier.planHash) return false
  if (later.latestObservationDate < earlier.latestObservationDate) return false
  if (later.previousSeriesCount < earlier.previousSeriesCount) return false
  if (later.latestObservationDate === earlier.latestObservationDate)
    return HEAD_SIX.every((field) => same(later[field], earlier[field]))
  return true
}

/** the first active ancestor along the predecessor chain (retire target); the chain is [H's predecessor, ...root] */
export function selectRetireTarget(chain) {
  for (const entry of chain) {
    if (entry.status === 'active') return entry.planHash
    if (entry.status === undefined)
      throw new RunnerBug(
        `dangling lineage: ${entry.planHash} named as a predecessor does not resolve`
      )
  }
  return null
}
/** the abandon target among active stale-marker siblings of chain ancestors: (depth, root, digest, attempt) ascending */
export function selectAbandonTarget(candidates) {
  const active = candidates.filter((entry) => entry.status === 'active')
  active.sort(
    (a, b) =>
      a.depth - b.depth ||
      (a.rootObservationDate < b.rootObservationDate
        ? -1
        : a.rootObservationDate > b.rootObservationDate
          ? 1
          : 0) ||
      (a.scanDigest < b.scanDigest ? -1 : a.scanDigest > b.scanDigest ? 1 : 0) ||
      a.attempt - b.attempt
  )
  return active[0] ?? null
}
/** the abandon reason from the unique chain node Y whose direct predecessor is G */
export function abandonReasonFor(successorY) {
  if (successorY?.revisionOf) return ABANDON_REASONS[0] // evidence_changed_mid_rebuild
  if (successorY?.supersedes) return ABANDON_REASONS[1] // superseded_by_version_upgrade
  throw new RunnerBug('the successor of a retired ancestor has no lineage pointer')
}

export const REPRESENTATIVE_ORDER = Object.freeze([
  'storage_unavailable',
  'prerequisite_missing',
  'cas_conflict',
  'plan_busy',
  'runner_bug',
  'builder_abort',
  'target_behind_head',
  'same_day_input_conflict',
  'written',
  'resumed',
  'same_input_noop',
  'up_to_date',
])
/** journal representative: among the portfolios at the max outcomeClass, the first in the total order */
export function representativeOf(portfolios) {
  if (!portfolios.length) return { outcome: 'ok', exitCode: 0 }
  const maxClass = Math.max(...portfolios.map((entry) => entry.outcomeClass))
  const pool = new Set(
    portfolios.filter((entry) => entry.outcomeClass === maxClass).map((entry) => entry.outcome)
  )
  const outcome = REPRESENTATIVE_ORDER.find((name) => pool.has(name))
  if (!outcome) throw new RunnerBug(`no representative among ${[...pool].join(',')}`)
  return { outcome, exitCode: maxClass }
}

const SUCCESS_STAGES = new Set(['written', 'same_input_noop', 'resumed'])
/** the portfolio outcome of a catch-up / rebuild from its rows (§3.7 C): failure row last, else success precedence */
export function outcomeFromRows(rows) {
  const last = rows[rows.length - 1]
  if (last && !SUCCESS_STAGES.has(last.stage))
    return last.stage === 'storage_error' ? 'storage_unavailable' : last.stage
  if (rows.some((row) => row.stage === 'written')) return 'written'
  if (rows.some((row) => row.stage === 'resumed')) return 'resumed'
  return 'same_input_noop'
}
export const outcomeClassOf = (outcome) => OUTCOME_CLASSES[outcome]
