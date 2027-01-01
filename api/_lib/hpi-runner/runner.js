// @ts-check
// PR-HPI-3e · one portfolio, one run (decision v28 §3.5 + §3.7 A / C). Every store call is bounded (120 s,
// abortable, single-flight fenced through the run's chain); every decision is taken on an authoritative
// snapshot that is re-read after each CAS conflict (never on a precomputed workflow). The result is the
// exact receipt portfolio entry — the same bytes go to the GCS run receipt, the journal and the
// `portfolio_done` IPC frame.

import { isTradingDay } from '../../../src/lib/market.js'
import { hashRecord } from '../jcs.js'
import {
  CALC_VERSION,
  EnvelopeInvalidError,
  POLICY_HASH,
  build,
} from '../holdings-price-index-record.js'
import * as realStore from '../holdings-price-index-store.js'
import {
  HPI_STORE_NOT_REMOTE,
  LEASE_MS,
  OUTCOME_CLASSES,
  planHashOf,
  virtualHead,
} from '../holdings-price-index-store.js'
import { SecurityMasterContractError } from '../adapters/security-master.js'
import { FINMIND_MAINTENANCE_CODE, findFinMindMaintenance } from '../finmind-maintenance.js'
import { EnvelopeSourceUnavailable, composeEnvelope } from './envelope.js'
import { headAfterRecord, reduceGeneration } from './head.js'
import { IO_TIMEOUT_MS, classifyIo, createSingleFlightChain, withDeadline } from './io.js'
import { HEARTBEAT_MS, LeaseError, createLease } from './lease.js'
import {
  basisOf,
  chainContains,
  headCell,
  headReadbackVerdict,
  outcomeClassWithRepair,
} from './receipt.js'
import {
  RunnerBug,
  abandonReasonFor,
  ambiguousHeadCasVerdict,
  classifyHeadEdge,
  outcomeFromRows,
  predecessorOf,
  resolveLocator,
  selectAbandonTarget,
  selectRetireTarget,
} from './state-machine.js'

export const REVISION_SCAN_DAYS = 30
export const MAX_AUTHORITY_RESTARTS = 2
export const MAX_REVISION_RESTARTS = 3
export const REVISION_ATTEMPT_ALERT_THRESHOLD = 3
const CHAIN_BOUND = 64
const CALENDAR_BOUND_DAYS = 45

/** PD-8: the typed detail of a FinMind maintenance deferral (receipt detail / storage_error row) */
function maintenanceDetail({ resumeAt }) {
  return `${FINMIND_MAINTENANCE_CODE}: deferred until ${resumeAt ?? '07:00 Asia/Taipei'}; nothing sealed`
}

/** ends the portfolio with `outcome` at the runner's current stage */
class Stop extends Error {
  constructor(outcome, detail = null) {
    super(`[hpi-runner] stop: ${outcome}${detail ? ` (${detail})` : ''}`)
    this.name = 'Stop'
    this.outcome = outcome
    this.detail = detail
  }
}
/** the authoritative basis moved under the runner: restart the reducer from the head read (≤2 per run) */
class Restart extends Error {
  constructor(why) {
    super(`[hpi-runner] restart: ${why}`)
    this.name = 'Restart'
  }
}
/** (a′): evidence changed mid-rebuild — rescan G and open a new attempt */
class RevisionRestart extends Error {
  constructor(why) {
    super(`[hpi-runner] revision restart: ${why}`)
    this.name = 'RevisionRestart'
  }
}

const addDays = (date, n) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
/** the next trading day strictly after `date` (bounded: the calendar never has 45 closed days in a row) */
export function nextTradingDay(date, calendar = isTradingDay) {
  for (let i = 1; i <= CALENDAR_BOUND_DAYS; i += 1) {
    const candidate = addDays(date, i)
    if (calendar(candidate)) return candidate
  }
  throw new RunnerBug(`no trading day within ${CALENDAR_BOUND_DAYS} days after ${date}`)
}
export function previousTradingDay(date, calendar = isTradingDay) {
  for (let i = 1; i <= CALENDAR_BOUND_DAYS; i += 1) {
    const candidate = addDays(date, -i)
    if (calendar(candidate)) return candidate
  }
  throw new RunnerBug(`no trading day within ${CALENDAR_BOUND_DAYS} days before ${date}`)
}
/** the economic dates of a generation: trading days in [start, end] */
export function tradingDaysBetween(start, end, calendar = isTradingDay) {
  const out = []
  if (!(start <= end)) return out
  let d = calendar(start) ? start : nextTradingDay(start, calendar)
  while (d <= end) {
    out.push(d)
    d = nextTradingDay(d, calendar)
  }
  return out
}
const isoAt = (ms) => new Date(ms).toISOString()
const maxIso = (a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)

/**
 * @param {{
 *   mode: 'shadow' | 'canonical', pid: string, targetDate: string, runId: string,
 *   now?: () => number, store?: any, storeOptions?: Record<string, unknown>, sources: any,
 *   version?: { calcVersion: string, policyHash: string }, calendar?: (date: string) => boolean,
 *   notifyAlert?: (input: any) => Promise<unknown>, onProgress?: (frame: { portfolioId: string, stage: string }) => void,
 *   onIoSettled?: (frame: { portfolioId: string, stage: string }) => void,
 *   ioTimeoutMs?: number, revisionScanDays?: number, timers?: { setInterval: typeof setInterval, clearInterval: typeof clearInterval }, heartbeatMs?: number,
 * }} input
 */
export async function runPortfolio(input) {
  const { mode, pid, targetDate, runId, sources } = input
  const now = input.now ?? (() => Date.now())
  const store = input.store ?? realStore
  const storeOptions = input.storeOptions ?? {}
  const version = input.version ?? { calcVersion: CALC_VERSION, policyHash: POLICY_HASH }
  const calendar = input.calendar ?? isTradingDay
  const notifyAlert = input.notifyAlert ?? (async () => {})
  const onProgress = input.onProgress ?? (() => {})
  const onIoSettled = input.onIoSettled ?? (() => {})
  const ioTimeoutMs = input.ioTimeoutMs ?? IO_TIMEOUT_MS
  const revisionScanDays = input.revisionScanDays ?? REVISION_SCAN_DAYS
  const timers = input.timers ?? { setInterval, clearInterval }
  const heartbeatMs = input.heartbeatMs ?? HEARTBEAT_MS
  const chain = createSingleFlightChain()
  const iso = () => isoAt(now())

  const ctx = {
    stage: 'pipeline',
    /** @type {any[]} */ rows: [],
    headObserved: false,
    /** @type {any} */ basisHead: null,
    /** the authoritative stored head (or virtual) the runner is working from */
    /** @type {{ head: any, versionToken: string | null } | null} */ working: null,
    /** @type {any} */ repair: null,
    /** @type {string | null} */ detail: null,
    restarts: 0,
    revisionRestarts: 0,
    /** @type {any} */ lease: null,
    /** @type {any} */ plan: null,
    pipelineStartDate: /** @type {string | null} */ (null),
    budget: { retire: 1, abandon: 1 },
    /** @type {boolean} */ concurrentCompletion: false,
    /** @type {string | null} */ conflictedPlan: null,
  }
  const setStage = (stage) => {
    ctx.stage = stage
    onProgress({ portfolioId: pid, stage })
  }
  const alert = async (payload) => {
    try {
      await notifyAlert(payload)
    } catch {
      /* alerts never change the outcome */
    }
  }

  // ---------- bounded I/O ----------
  function mapIo(error, label) {
    if (
      error instanceof Stop ||
      error instanceof Restart ||
      error instanceof RevisionRestart ||
      error instanceof RunnerBug
    )
      return error
    if (error?.code === HPI_STORE_NOT_REMOTE) {
      // the store is not remote-authoritative: a prerequisite of the whole run (stage pipeline, no head)
      ctx.stage = 'pipeline'
      ctx.headObserved = false
      ctx.working = null
      ctx.basisHead = null
      return new Stop('prerequisite_missing', error.message)
    }
    const kind = classifyIo(error)
    if (kind === 'storage_unavailable')
      return new Stop('storage_unavailable', `${label}: ${error?.message ?? error}`)
    if (kind === 'cas_conflict') return error
    return new RunnerBug(`${label}: ${error?.message ?? error}`)
  }
  async function io(label, fn) {
    try {
      return await withDeadline((signal) => fn({ ...storeOptions, signal }), {
        ms: ioTimeoutMs,
        signal: chain.signal,
        label,
      })
    } catch (error) {
      throw mapIo(error, label)
    } finally {
      onIoSettled({ portfolioId: pid, stage: ctx.stage })
    }
  }
  const isVersionConflict = (error) => classifyIo(error) === 'cas_conflict'
  const readHead = () => io('readHead', (o) => store.readHead(mode, pid, o))
  const readPlan = (planHash) =>
    io(`readPlan ${planHash.slice(0, 8)}`, (o) => store.readPlan(mode, pid, planHash, o))
  const readObservation = (planHash, date) =>
    io(`readObservation ${date}`, (o) => store.readObservation(mode, pid, planHash, date, o))

  function newPlan({
    pipelineStartDate,
    revisionOf,
    supersedes,
    calcVersion = version.calcVersion,
    policyHash = version.policyHash,
  }) {
    const createdAt = iso()
    const plan = {
      planHash: '',
      portfolioId: pid,
      pipelineStartDate,
      calcVersion,
      policyHash,
      revisionOf,
      supersedes,
      status: 'active',
      abandonReason: null,
      leaseOwner: runId,
      leaseExpiresAt: isoAt(Date.parse(createdAt) + LEASE_MS),
      createdAt,
      updatedAt: createdAt,
    }
    plan.planHash = planHashOf(plan)
    return plan
  }
  const initialPlanHash = (pipelineStartDate) =>
    planHashOf({
      calcVersion: version.calcVersion,
      policyHash: version.policyHash,
      portfolioId: pid,
      pipelineStartDate,
      revisionOf: null,
      supersedes: null,
    })

  function mapLease(error, stageForBusy = null) {
    if (error instanceof LeaseError) {
      if (error.outcome === 'runner_bug') return new RunnerBug(error.message)
      if (stageForBusy && error.outcome === 'plan_busy') ctx.stage = stageForBusy
      return new Stop(error.outcome, error.message)
    }
    return mapIo(error, 'lease')
  }
  async function acquireLease(snapshot) {
    if (ctx.lease) ctx.lease.stopHeartbeat()
    const lease = createLease({
      mode,
      pid,
      runId,
      chain,
      now,
      storeOptions,
      ioTimeoutMs,
      casPlanImpl: store.casPlan,
    })
    try {
      await lease.acquire(snapshot)
    } catch (error) {
      throw mapLease(error)
    }
    lease.startHeartbeat({
      intervalMs: heartbeatMs,
      setIntervalImpl: timers.setInterval,
      clearIntervalImpl: timers.clearInterval,
    })
    ctx.lease = lease
    ctx.plan = lease.holder.plan
    return lease
  }

  // ---------- head CAS (I2 classified, composite deadline, ambiguity arbitration) ----------
  /**
   * @returns {Promise<{ committed: true, versionToken: string } | { committed: false, readback: { payload: any, versionToken: string | null } }>}
   */
  async function casHead(next, { desiredPlan = null, markerBound = false, label = 'head CAS' }) {
    const pre = ctx.working.versionToken === null ? null : ctx.working.head
    classifyHeadEdge({ previous: pre, next, desiredPlan, markerBound })
    const expectedToken = ctx.working.versionToken
    let result
    try {
      result = await withDeadline(
        (signal) =>
          ctx.lease.withRenewalThen(
            () => store.writeHead(mode, pid, next, expectedToken, { ...storeOptions, signal }),
            label
          ),
        { ms: ioTimeoutMs, signal: chain.signal, label }
      ).finally(() => onIoSettled({ portfolioId: pid, stage: ctx.stage }))
    } catch (error) {
      if (error instanceof LeaseError) throw mapLease(error)
      if (isVersionConflict(error)) {
        const readback = await readHead()
        return { committed: false, readback }
      }
      if (classifyIo(error) === 'storage_unavailable') {
        // ambiguous: the write may have linearised — decide from an authoritative readback
        const readback = await readHead()
        const verdict = ambiguousHeadCasVerdict({ desired: next, pre, expectedToken, readback })
        if (verdict === 'committed')
          return {
            committed: true,
            versionToken: String(readback.versionToken),
            ...(readback.payload ? { head: readback.payload } : {}),
          }
        if (verdict === 'unknown')
          throw new Stop('storage_unavailable', `${label}: ambiguous head CAS, readback unchanged`)
        throw new Restart(`${label}: ambiguous head CAS, readback is a third head`)
      }
      throw mapIo(error, label)
    }
    return { committed: true, versionToken: String(result.versionToken) }
  }

  // ---------- step 1: head read, guard, pipeline, plan, lease ----------
  async function stepHeadRead() {
    setStage('head_read')
    const head = await readHead()
    ctx.headObserved = true
    if (head.payload) {
      ctx.working = { head: head.payload, versionToken: String(head.versionToken) }
      ctx.basisHead = basisOf(head.payload, head.versionToken)
      if (targetDate < head.payload.latestObservationDate) throw new Stop('target_behind_head')
      const pipeline = await io('readPipeline', (o) => store.readPipeline(mode, pid, o))
      if (!pipeline.payload) throw new RunnerBug('a stored head without pipeline.json')
      ctx.pipelineStartDate = pipeline.payload.pipelineStartDate
    } else {
      // virtual head: pipeline.json create-or-read decides pipelineStartDate (first run: the target date)
      const created = await io('createPipeline', (o) =>
        store.createPipeline(
          mode,
          pid,
          { pipelineStartDate: targetDate, createdAt: iso(), createdByRunId: runId },
          o
        )
      )
      ctx.pipelineStartDate = created.payload.pipelineStartDate
      const head0 = virtualHead(initialPlanHash(ctx.pipelineStartDate))
      ctx.working = { head: head0, versionToken: null }
      ctx.basisHead = basisOf(head0, null)
      if (targetDate < ctx.pipelineStartDate)
        throw new Stop('target_behind_head', `pipeline starts ${ctx.pipelineStartDate}`)
    }
  }
  async function stepPlanAndLease() {
    const G = ctx.working.head.planHash
    let plan = await readPlan(G)
    if (!plan.payload) {
      if (ctx.working.versionToken !== null)
        throw new RunnerBug(`head points at plan ${G} which does not exist`)
      const fresh = newPlan({
        pipelineStartDate: ctx.pipelineStartDate,
        revisionOf: null,
        supersedes: null,
      })
      if (fresh.planHash !== G)
        throw new RunnerBug(`initial plan hashes to ${fresh.planHash}, head expects ${G}`)
      const created = await io('createPlan', (o) => store.createPlan(mode, pid, fresh, o))
      plan = { payload: created.payload, versionToken: created.versionToken }
    }
    if (plan.payload.status !== 'active') {
      // stale basis: the head's plan is terminal — re-read; a moved head restarts, the same head breaks I1
      const again = await readHead()
      const moved = again.payload
        ? again.payload.planHash !== G || String(again.versionToken) !== ctx.working.versionToken
        : ctx.working.versionToken !== null
      if (moved) throw new Restart('head plan is terminal and the head moved')
      throw new RunnerBug(`I1 broken: head plan ${G} is ${plan.payload.status}`)
    }
    await acquireLease({ plan: plan.payload, versionToken: String(plan.versionToken) })
  }

  // ---------- step 1½: repair edge ----------
  async function scanRepair() {
    const G = ctx.plan.planHash
    const chainNodes = []
    const chainSet = new Set([G])
    let current = ctx.plan
    for (let depth = 1; ; depth += 1) {
      const planHash = predecessorOf(current)
      if (planHash === null) break
      if (chainSet.has(planHash))
        throw new RunnerBug(`predecessor chain cycle: ${planHash} appears more than once`)
      if (depth > CHAIN_BOUND) break
      const read = await readPlan(planHash)
      if (!read.payload)
        throw new RunnerBug(`dangling lineage: ${planHash} named as a predecessor does not resolve`)
      chainNodes.push({
        planHash,
        plan: read.payload,
        status: read.payload.status,
        depth,
        successor: current,
      })
      chainSet.add(planHash)
      current = read.payload
    }
    const retire = selectRetireTarget(chainNodes)
    const candidates = []
    for (const node of chainNodes) {
      const markers = await io(`listStaleMarkers ${node.planHash.slice(0, 8)}`, (o) =>
        store.listStaleMarkers(mode, pid, node.planHash, o)
      )
      for (const locator of markers) {
        const marker = await io(`readStaleMarker ${locator.attempt}`, (o) =>
          store.readStaleMarker(mode, pid, node.planHash, locator, o)
        )
        if (!marker.payload) continue
        const X = marker.payload.newPlanHash
        if (chainSet.has(X)) continue
        const planX = await readPlan(X)
        if (!planX.payload || planX.payload.status !== 'active') continue
        const r = planX.payload.revisionOf
        const bound =
          r &&
          r.oldPlanHash === node.planHash &&
          r.rootObservationDate === marker.payload.rootObservationDate &&
          r.scanDigest === marker.payload.scanDigest &&
          r.attempt === marker.payload.attempt
        if (!bound) continue
        candidates.push({
          planHash: X,
          status: 'active',
          depth: node.depth,
          rootObservationDate: locator.rootObservationDate,
          scanDigest: locator.scanDigest,
          attempt: locator.attempt,
          reason: abandonReasonFor(node.successor),
        })
      }
    }
    const abandon = selectAbandonTarget(candidates)
    return { retire, abandon }
  }
  /** P(X): two authoritative head reads around the lineage proof, then the CAS on X's own token */
  async function repairAction(kind, target, reason) {
    const expectedStatus = kind === 'retire' ? 'done' : 'abandoned'
    const isExpected = (plan) =>
      plan.status === expectedStatus && (kind === 'retire' || plan.abandonReason === reason)
    const action = {
      target,
      kind,
      status: 'noop',
      reason: kind === 'abandon' ? reason : null,
      detail: null,
      fence: {
        headPlanHash: ctx.plan.planHash,
        versionTokenAtRead1: null,
        versionTokenAtRead3: null,
      },
    }
    try {
      const read1 = await readHead()
      if (!read1.payload || read1.payload.planHash === target)
        throw new RunnerBug(
          `P(${target.slice(0, 8)}): head ${read1.payload?.planHash ?? 'absent'} does not dominate the target`
        )
      action.fence.headPlanHash = read1.payload.planHash
      action.fence.versionTokenAtRead1 = String(read1.versionToken)
      const proven =
        read1.payload.planHash === ctx.plan.planHash ||
        (await chainContains(ctx.plan, target, async (h) => (await readPlan(h)).payload))
      if (!proven) return { ...action, status: 'deferred', detail: 'cas_conflict' }
      const read3 = await readHead()
      action.fence.versionTokenAtRead3 = read3.payload ? String(read3.versionToken) : null
      if (!read3.payload || read3.payload.planHash !== read1.payload.planHash)
        return { ...action, status: 'deferred', detail: 'cas_conflict' }
      const X = await readPlan(target)
      if (!X.payload) throw new RunnerBug(`P(${target.slice(0, 8)}): target plan vanished`)
      if (X.payload.status !== 'active') {
        if (isExpected(X.payload)) return { ...action, status: 'noop' }
        throw new RunnerBug(
          `P(${target.slice(0, 8)}): target is ${X.payload.status}/${X.payload.abandonReason}, expected ${expectedStatus}/${reason}`
        )
      }
      const next = {
        ...X.payload,
        status: expectedStatus,
        abandonReason: kind === 'abandon' ? reason : null,
        updatedAt: maxIso(iso(), X.payload.updatedAt),
      }
      try {
        await io(`casPlan ${kind}`, (o) =>
          store.casPlan(mode, pid, X.payload, next, X.versionToken, o)
        )
      } catch (error) {
        if (!isVersionConflict(error)) throw error
      }
      const readback = await readPlan(target)
      if (!readback.payload)
        throw new RunnerBug(`P(${target.slice(0, 8)}): target vanished after CAS`)
      if (isExpected(readback.payload)) return { ...action, status: 'done' }
      if (readback.payload.status === 'active')
        return { ...action, status: 'deferred', detail: 'cas_conflict' }
      throw new RunnerBug(
        `P(${target.slice(0, 8)}): readback is ${readback.payload.status}/${readback.payload.abandonReason}, incompatible with ${expectedStatus}/${reason}`
      )
    } catch (error) {
      if (error instanceof Stop && error.outcome === 'storage_unavailable')
        return {
          ...action,
          status: 'failed_transient',
          detail: error.detail ?? 'storage_unavailable',
        }
      if (error instanceof RunnerBug)
        return { ...action, status: 'failed_bug', detail: error.message }
      if (error instanceof Stop) return { ...action, status: 'failed_bug', detail: error.message }
      throw error
    }
  }
  const classOfAction = { done: 0, noop: 0, deferred: 0, failed_bug: 1, failed_transient: 2 }
  function finalizeRepair() {
    const repair = ctx.repair
    if (!repair) return
    repair.actions.sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0))
    repair.cleanupClass =
      repair.scan === 'complete'
        ? repair.actions.reduce((max, a) => Math.max(max, classOfAction[a.status]), 0)
        : repair.scan === 'failed_bug'
          ? 1
          : 2
  }
  async function stepRepair() {
    setStage('repair')
    ctx.repair = { scan: 'complete', actions: [], cleanupClass: 0 }
    let targets
    try {
      targets = await scanRepair()
    } catch (error) {
      if (error instanceof Stop && error.outcome === 'storage_unavailable') {
        ctx.repair.scan = 'failed_transient'
        return
      }
      if (error instanceof RunnerBug || error instanceof Stop) {
        ctx.repair.scan = 'failed_bug'
        return
      }
      throw error
    }
    if (targets.retire && ctx.budget.retire > 0) {
      ctx.budget.retire -= 1
      ctx.repair.actions.push(await repairAction('retire', targets.retire, null))
    }
    if (targets.abandon && ctx.budget.abandon > 0) {
      ctx.budget.abandon -= 1
      ctx.repair.actions.push(
        await repairAction('abandon', targets.abandon.planHash, targets.abandon.reason)
      )
    }
  }
  /** post-head cleanup (revision (h), upgrade (c)): only when that kind's budget is unused and the scan completed */
  async function postHeadRetire(target) {
    if (!ctx.repair || ctx.repair.scan !== 'complete' || ctx.budget.retire <= 0) return
    ctx.budget.retire -= 1
    ctx.repair.actions.push(await repairAction('retire', target, null))
  }

  // ---------- envelope + record for one date ----------
  // #15: the one opt-in of `preservePermanentSourceContract` — a permanent source failure the security master
  // had already observed when the deadline aborted it stays the runner's bug instead of becoming a timeout
  const compose = (observationDate, predecessorRecord) =>
    withDeadline(
      (signal) =>
        composeEnvelope({ pid, observationDate, predecessorRecord, deps: sources, signal }),
      {
        ms: ioTimeoutMs,
        signal: chain.signal,
        label: `envelope ${observationDate}`,
        preservePermanentSourceContract: true,
      }
    ).finally(() => onIoSettled({ portfolioId: pid, stage: ctx.stage }))
  const row = (observationDate, stage, record, detail, planHash) => ({
    observationDate,
    stage,
    kind: record?.kind ?? null,
    recordHash: record?.recordHash ?? null,
    detail,
    planHash,
    basis: basisOf(ctx.working.head, ctx.working.versionToken),
  })

  /**
   * The write loop shared by catch-up (G = head plan), version upgrade (G_v with a `switch` on the first
   * observation) and revision rebuild (G' with no head writes). Returns the last record.
   */
  async function writeDates({
    planHash,
    dates,
    predecessor,
    genHead,
    headWrites,
    desiredPlan,
    onEvidenceChanged,
  }) {
    let previous = predecessor
    let localHead = genHead
    for (const d of dates) {
      onProgress({ portfolioId: pid, stage: ctx.stage })
      let envelope
      try {
        envelope = await compose(d, previous)
      } catch (error) {
        // #15: a permanent source failure first — the runner's bug (class 1), never a storage outage. Thrown
        // directly, not through mapIo: mapIo consults classifyIo, and this must not depend on it
        if (error instanceof SecurityMasterContractError)
          throw new RunnerBug(`envelope ${d}: ${error.message}`)
        // PD-8: FinMind's Sunday window refused a source this envelope needs. Stop BEFORE build / observation /
        // head: nothing is sealed for ${d}, so the next run outside the window recomposes the same date. The
        // closed §3.1 outcome set has no `deferred`; the in-loop transient outcome is storage_unavailable with a
        // typed `finmind_maintenance` detail (an outcome of its own would be a run-receipt contract change).
        const maintenanceInLoop = findFinMindMaintenance(error)
        if (maintenanceInLoop) {
          const detail = maintenanceDetail(maintenanceInLoop)
          ctx.rows.push(row(d, 'storage_error', null, detail, planHash))
          throw new Stop('storage_unavailable', detail)
        }
        if (
          error instanceof EnvelopeSourceUnavailable ||
          classifyIo(error) === 'storage_unavailable'
        ) {
          ctx.rows.push(row(d, 'storage_error', null, error.message, planHash))
          throw new Stop('storage_unavailable', error.message)
        }
        throw mapIo(error, `envelope ${d}`)
      }
      let record
      try {
        record = build(envelope)
      } catch (error) {
        if (error instanceof EnvelopeInvalidError) {
          ctx.rows.push(row(d, 'builder_abort', null, error.detail ?? error.message, planHash))
          throw new Stop('builder_abort', error.detail ?? error.message)
        }
        throw new RunnerBug(`build ${d}: ${error?.message ?? error}`)
      }
      let written
      try {
        written = await ctx.lease.withRenewalThen(
          () =>
            io(`createObservation ${d}`, (o) =>
              store.createObservation(mode, pid, planHash, record, o)
            ),
          `renewal before observation ${d}`
        )
      } catch (error) {
        const mapped = error instanceof LeaseError ? mapLease(error) : error
        if (mapped instanceof Stop && mapped.outcome === 'cas_conflict') {
          ctx.rows.push(row(d, 'cas_conflict', null, mapped.detail, planHash))
          throw mapped
        }
        if (mapped instanceof Stop && mapped.outcome === 'storage_unavailable') {
          ctx.rows.push(row(d, 'storage_error', null, mapped.detail, planHash))
          throw mapped
        }
        throw mapped
      }
      if (written.outcome === 'conflict') {
        if (written.payload.inputHash === record.inputHash)
          throw new RunnerBug(`observation ${d}: same inputHash, different record bytes`)
        if (onEvidenceChanged) await onEvidenceChanged(d, written.payload)
        await io(`createConflict ${d}`, (o) => store.createConflict(mode, pid, planHash, record, o))
        ctx.rows.push(row(d, 'same_day_input_conflict', null, record.inputHash, planHash))
        // scripts/notify-alert.mjs takes P0 | P1 | P2 only; 'warning' was rejected there and the rejection
        // swallowed by alert() below, so this alert could never have been delivered
        await alert({
          severity: 'P1',
          title: `HPI ${pid} ${d}: same-day input conflict`,
          dedupeKey: `hpi-conflict:${pid}:${d}:${record.inputHash}`,
          body: `stored inputHash ${written.payload.inputHash}, new ${record.inputHash}`,
        })
        throw new Stop('same_day_input_conflict', record.inputHash)
      }
      const stored =
        written.outcome === 'created'
          ? (await readObservation(planHash, d)).payload
          : written.payload
      if (!stored || stored.recordHash !== record.recordHash)
        throw new RunnerBug(
          `observation ${d}: readback ${stored?.recordHash ?? 'absent'} ≠ ${record.recordHash}`
        )
      if (!headWrites) {
        ctx.rows.push(
          row(d, written.outcome === 'created' ? 'written' : 'resumed', record, null, planHash)
        )
        localHead = headAfterRecord(localHead, record, iso())
        previous = record
        continue
      }
      // head edge: create (virtual) / extend (same plan) / switch (first observation of an upgrade generation)
      const pointsHere =
        ctx.working.head.planHash === planHash &&
        ctx.working.head.latestObservationDate === d &&
        ctx.working.head.latestRecordHash === record.recordHash
      if (written.outcome === 'exists' && pointsHere) {
        ctx.rows.push(row(d, 'same_input_noop', record, null, planHash))
        localHead = ctx.working.head
        previous = record
        continue
      }
      const next = headAfterRecord(localHead, record, iso())
      const rowStage = written.outcome === 'created' ? 'written' : 'resumed'
      let result
      try {
        result = await casHead(next, { desiredPlan, label: `head ${rowStage} ${d}` })
      } catch (error) {
        if (error instanceof Stop && error.outcome === 'storage_unavailable')
          ctx.rows.push(row(d, 'storage_error', null, error.detail, planHash))
        if (error instanceof Stop && error.outcome === 'cas_conflict')
          ctx.rows.push(row(d, 'cas_conflict', null, error.detail, planHash))
        throw error
      }
      if (result.committed) {
        ctx.rows.push(row(d, rowStage, record, null, planHash))
        ctx.working = { head: result.head ?? next, versionToken: result.versionToken }
        if (desiredPlan && desiredPlan.planHash !== localHead.planHash) {
          /* unreachable: localHead already carries the desired plan */
        }
      } else {
        const rb = result.readback
        const contains =
          rb.payload && rb.payload.planHash === planHash && rb.payload.latestObservationDate >= d
        if (!contains) {
          ctx.rows.push(
            row(
              d,
              'cas_conflict',
              null,
              `head is ${rb.payload?.planHash?.slice(0, 8) ?? 'absent'}@${rb.payload?.latestObservationDate ?? '-'}`,
              planHash
            )
          )
          throw new Stop('cas_conflict', 'head moved away')
        }
        ctx.working = { head: rb.payload, versionToken: String(rb.versionToken) }
        ctx.rows.push(row(d, 'same_input_noop', record, null, planHash))
      }
      localHead = ctx.working.head
      previous = record
      onProgress({ portfolioId: pid, stage: ctx.stage })
    }
    return previous
  }

  // ---------- step 2: version check / upgrade ----------
  async function stepVersionCheck() {
    setStage('version_check')
    const G = ctx.plan
    if (G.calcVersion === version.calcVersion && G.policyHash === version.policyHash) return false
    const head = ctx.working.head
    const start = head.latestObservationDate
      ? nextTradingDay(head.latestObservationDate, calendar)
      : ctx.pipelineStartDate
    const previousSeriesCount = head.previousSeriesCount + (head.seriesId ? 1 : 0)
    const planV = newPlan({
      pipelineStartDate: start,
      revisionOf: null,
      supersedes: { oldPlanHash: G.planHash, previousSeriesCount },
    })
    const created = await io('createPlan upgrade', (o) => store.createPlan(mode, pid, planV, o))
    await acquireLease({ plan: created.payload, versionToken: String(created.versionToken) })
    const genHead = {
      planHash: planV.planHash,
      latestObservationDate: null,
      latestRecordKind: null,
      latestRecordHash: null,
      seriesId: null,
      seriesStartDate: null,
      previousSeriesCount,
      stalePending: false,
    }
    // skip 3–4; catch-up from the new generation's start; the first committed observation switches the head
    if (targetDate < start)
      throw new Stop('target_behind_head', `upgrade generation starts ${start}`)
    const dates = tradingDaysBetween(start, targetDate, calendar)
    await writeDates({
      planHash: planV.planHash,
      dates,
      predecessor: null,
      genHead,
      headWrites: true,
      desiredPlan: ctx.plan,
      onEvidenceChanged: null,
    })
    if (ctx.working.head.planHash === planV.planHash) await postHeadRetire(G.planHash)
    return true
  }

  // ---------- step 4: revision scan ----------
  async function scanGeneration(plan) {
    const { planHash, pipelineStartDate } = plan
    const head = ctx.working.head
    // Upgrade generations have no observations before their own start. Revisions inherit that start.
    const all = tradingDaysBetween(pipelineStartDate, head.latestObservationDate, calendar)
    const window = all.slice(-revisionScanDays)
    let previous = null
    if (window.length && window[0] !== all[0]) {
      const before = all[all.indexOf(window[0]) - 1]
      previous = (await readObservation(planHash, before)).payload
      if (!previous)
        throw new RunnerBug(`generation ${planHash.slice(0, 8)} lacks observation ${before}`)
    }
    const diffs = []
    for (const d of window) {
      onProgress({ portfolioId: pid, stage: ctx.stage })
      const stored = (await readObservation(planHash, d)).payload
      if (!stored) throw new RunnerBug(`generation ${planHash.slice(0, 8)} lacks observation ${d}`)
      let envelope
      try {
        envelope = await compose(d, previous)
      } catch (error) {
        // #15: a permanent source failure first — the runner's bug (class 1), never a storage outage (not via
        // mapIo, which consults classifyIo)
        if (error instanceof SecurityMasterContractError)
          throw new RunnerBug(`scan ${d}: ${error.message}`)
        // PD-8: a maintenance refusal mid-scan is not an evidence diff and opens no revision
        const maintenanceInScan = findFinMindMaintenance(error)
        if (maintenanceInScan)
          throw new Stop('storage_unavailable', maintenanceDetail(maintenanceInScan))
        if (
          error instanceof EnvelopeSourceUnavailable ||
          classifyIo(error) === 'storage_unavailable'
        )
          throw new Stop('storage_unavailable', error.message)
        throw mapIo(error, `scan ${d}`)
      }
      const newInputHash = hashRecord(envelope)
      if (newInputHash !== stored.inputHash) diffs.push([d, newInputHash])
      previous = stored
      onProgress({ portfolioId: pid, stage: ctx.stage })
    }
    return diffs
  }

  // ---------- revision (a)–(h) + resume ----------
  async function locate(G, root, currentDigest) {
    const listed = await io('listStaleMarkers', (o) => store.listStaleMarkers(mode, pid, G, o))
    const markers = []
    for (const locator of listed.filter((m) => m.rootObservationDate === root)) {
      const marker = await io(`readStaleMarker ${locator.attempt}`, (o) =>
        store.readStaleMarker(mode, pid, G, locator, o)
      )
      if (!marker.payload) throw new RunnerBug(`listed marker ${locator.key} is not readable`)
      const plan = await readPlan(marker.payload.newPlanHash)
      markers.push({
        scanDigest: locator.scanDigest,
        attempt: locator.attempt,
        planStatus: plan.payload?.status ?? null,
        marker: marker.payload,
        plan: plan.payload,
      })
    }
    return resolveLocator({ markers, currentDigest })
  }
  const revisionPlanHash = (G, root, scanDigest, attempt) =>
    planHashOf({
      calcVersion: G.calcVersion,
      policyHash: G.policyHash,
      portfolioId: G.portfolioId,
      pipelineStartDate: G.pipelineStartDate,
      revisionOf: { oldPlanHash: G.planHash, rootObservationDate: root, scanDigest, attempt },
      supersedes: null,
    })

  /** (b)–(h) for a located attempt; `markStale` false on resume (head already stale) */
  async function revisionRun({ G, root, scanDigest, attempt, existingMarker, markStale }) {
    setStage('revision')
    const head = ctx.working.head
    if (attempt >= REVISION_ATTEMPT_ALERT_THRESHOLD)
      await alert({
        severity: 'P2',
        title: `HPI ${pid}: revision attempt ${attempt}`,
        dedupeKey: `hpi-revision-attempt:${pid}:${root}:${scanDigest}:${attempt}`,
        body: `generation ${G.planHash} root ${root}`,
      })
    const newPlanHash = revisionPlanHash(G, root, scanDigest, attempt)
    // (b) marker create-only (read back and compared when it exists)
    let marker = existingMarker
    if (!marker) {
      const affectedDates = tradingDaysBetween(root, head.latestObservationDate, calendar)
      const created = await io('createStaleMarker', (o) =>
        store.createStaleMarker(
          mode,
          pid,
          G.planHash,
          {
            rootObservationDate: root,
            oldPlanHash: G.planHash,
            newPlanHash,
            scanDigest,
            attempt,
            affectedDates,
            createdAt: iso(),
          },
          o
        )
      )
      marker = created.payload
    }
    if (marker.newPlanHash !== newPlanHash)
      throw new RunnerBug(
        `stale marker ${root}-${scanDigest.slice(0, 8)}-${attempt} names ${marker.newPlanHash}, recomputed ${newPlanHash}`
      )
    // (c) head mark_stale
    if (markStale && !ctx.working.head.stalePending) {
      const next = {
        ...ctx.working.head,
        stalePending: true,
        updatedAt: maxIso(iso(), ctx.working.head.updatedAt),
      }
      const result = await casHead(next, { markerBound: true, label: 'head mark_stale' })
      if (result.committed)
        ctx.working = { head: result.head ?? next, versionToken: result.versionToken }
      else {
        const rb = result.readback
        if (!(rb.payload && rb.payload.planHash === G.planHash && rb.payload.stalePending === true))
          throw new Stop('cas_conflict', 'mark_stale lost the head')
        ctx.working = { head: rb.payload, versionToken: String(rb.versionToken) }
      }
    }
    // (d) plan G' create-only / lease
    const fresh = newPlan({
      pipelineStartDate: G.pipelineStartDate,
      revisionOf: { oldPlanHash: G.planHash, rootObservationDate: root, scanDigest, attempt },
      supersedes: null,
      calcVersion: G.calcVersion,
      policyHash: G.policyHash,
    })
    if (fresh.planHash !== newPlanHash) throw new RunnerBug('revision plan hash mismatch')
    const created = await io('createPlan revision', (o) => store.createPlan(mode, pid, fresh, o))
    if (created.payload.status === 'abandoned') return 'abandoned'
    if (created.payload.status === 'done')
      throw new RunnerBug(
        `revision plan ${newPlanHash.slice(0, 8)} is done while ${G.planHash.slice(0, 8)} is still the head`
      )
    await acquireLease({ plan: created.payload, versionToken: String(created.versionToken) })
    const planPrime = ctx.plan
    // (e) whole-generation rebuild on G' (no head writes); evidence changed mid-rebuild ⇒ (a′)
    const dates = tradingDaysBetween(G.pipelineStartDate, head.latestObservationDate, calendar)
    const genHead = {
      planHash: planPrime.planHash,
      latestObservationDate: null,
      latestRecordKind: null,
      latestRecordHash: null,
      seriesId: null,
      seriesStartDate: null,
      previousSeriesCount: planPrime.supersedes?.previousSeriesCount ?? 0,
      stalePending: false,
    }
    const records = []
    await writeDates({
      planHash: planPrime.planHash,
      dates,
      predecessor: null,
      genHead,
      headWrites: false,
      desiredPlan: null,
      onEvidenceChanged: async (d) => {
        ctx.conflictedPlan = planPrime.planHash
        throw new RevisionRestart(
          `observation ${d} of ${planPrime.planHash.slice(0, 8)} has a different inputHash`
        )
      },
    })
    for (const d of dates) {
      const stored = (await readObservation(planPrime.planHash, d)).payload
      if (!stored) throw new RunnerBug(`rebuilt generation lacks ${d}`)
      records.push(stored)
    }
    // (g) head switch to G'
    const desired = reduceGeneration(planPrime, records, maxIso(iso(), ctx.working.head.updatedAt))
    if (desired.latestObservationDate !== ctx.working.head.latestObservationDate)
      throw new RunnerBug('rebuilt generation does not reach the head date')
    for (let attemptCas = 0; attemptCas < 2; attemptCas += 1) {
      const result = await casHead(desired, { desiredPlan: planPrime, label: 'head switch' })
      if (result.committed) {
        ctx.working = { head: result.head ?? desired, versionToken: result.versionToken }
        break
      }
      const rb = result.readback
      if (rb.payload?.planHash === planPrime.planHash) {
        ctx.concurrentCompletion = true
        ctx.working = { head: rb.payload, versionToken: String(rb.versionToken) }
        return 'completed_by_another_run'
      }
      if (!rb.payload || rb.payload.planHash !== G.planHash)
        throw new Stop('cas_conflict', 'head was taken by another generation')
      ctx.working = { head: rb.payload, versionToken: String(rb.versionToken) }
      if (attemptCas === 1) throw new Stop('cas_conflict', 'head switch conflicted twice')
    }
    // (h) retire G
    await postHeadRetire(G.planHash)
    return 'switched'
  }
  async function revisionStart(diffs) {
    const G = ctx.plan
    const root = diffs[0][0]
    const scanDigest = hashRecord(diffs)
    for (let guard = 0; guard < 3; guard += 1) {
      const located = await locate(G.planHash, root, scanDigest)
      const attempt = located.attempt
      const existingMarker = located.kind === 'reuse' ? located.marker : null
      // (a′) after a mid-rebuild conflict: resolving to the SAME attempt again means the conflicting record is not
      // explained by any evidence change (the digest would have moved) — a foreign write under G', not a revision path
      if (existingMarker && existingMarker.newPlanHash === ctx.conflictedPlan)
        throw new RunnerBug(
          `revision attempt ${attempt} conflicted mid-rebuild and the rescan resolves to it again`
        )
      const verdict = await revisionRun({
        G,
        root,
        scanDigest,
        attempt,
        existingMarker,
        markStale: !ctx.working.head.stalePending,
      })
      if (verdict !== 'abandoned') return verdict
    }
    throw new RunnerBug('revision attempt kept resolving to an abandoned plan')
  }
  async function revisionResume() {
    setStage('revision')
    const G = ctx.plan
    const listed = await io('listStaleMarkers', (o) =>
      store.listStaleMarkers(mode, pid, G.planHash, o)
    )
    if (!listed.length) throw new RunnerBug('stalePending without a stale marker')
    const markers = []
    for (const locator of listed) {
      const marker = await io(`readStaleMarker ${locator.attempt}`, (o) =>
        store.readStaleMarker(mode, pid, G.planHash, locator, o)
      )
      if (marker.payload) markers.push({ locator, marker: marker.payload })
    }
    markers.sort(
      (a, b) =>
        Date.parse(b.marker.createdAt) - Date.parse(a.marker.createdAt) ||
        b.locator.attempt - a.locator.attempt
    )
    const newest = markers[0]
    if (!newest) throw new RunnerBug('stalePending without a readable stale marker')
    const { rootObservationDate: root, scanDigest, attempt } = newest.locator
    const planPrime = await readPlan(newest.marker.newPlanHash)
    const status = planPrime.payload?.status ?? null
    if (status === 'done')
      throw new RunnerBug(
        `resume: revision plan ${newest.marker.newPlanHash.slice(0, 8)} is done while the head is still ${G.planHash.slice(0, 8)}`
      )
    if (status === 'abandoned') {
      const located = await locate(G.planHash, root, scanDigest)
      return revisionRun({
        G,
        root,
        scanDigest,
        attempt: located.attempt,
        existingMarker: located.kind === 'reuse' ? located.marker : null,
        markStale: false,
      })
    }
    return revisionRun({
      G,
      root,
      scanDigest,
      attempt,
      existingMarker: newest.marker,
      markStale: false,
    })
  }

  // ---------- step 5: catch-up ----------
  async function stepCatchUp() {
    setStage('catch_up')
    const G = ctx.plan
    const head = ctx.working.head
    if (head.latestObservationDate === targetDate) return
    const start = head.latestObservationDate
      ? nextTradingDay(head.latestObservationDate, calendar)
      : ctx.pipelineStartDate
    let predecessor = null
    if (head.latestObservationDate) {
      predecessor = (await readObservation(G.planHash, head.latestObservationDate)).payload
      if (!predecessor)
        throw new RunnerBug(`head observation ${head.latestObservationDate} is missing`)
    }
    const dates = tradingDaysBetween(start, targetDate, calendar)
    await writeDates({
      planHash: G.planHash,
      dates,
      predecessor,
      genHead: head,
      headWrites: true,
      desiredPlan: null,
      onEvidenceChanged: null,
    })
  }

  // ---------- the run ----------
  const completedStep = async (work) => {
    const result = await work()
    onProgress({ portfolioId: pid, stage: ctx.stage })
    return result
  }
  async function execute() {
    setStage('pipeline')
    await io('store probe', async (o) => (store.probe ? store.probe(mode, o) : null))
    for (;;) {
      try {
        await completedStep(stepHeadRead)
        await completedStep(stepPlanAndLease)
        if (!ctx.repair) await completedStep(stepRepair)
        const upgraded = await completedStep(stepVersionCheck)
        if (upgraded) return
        // revision lane: resume (head stale) or scan; a mid-rebuild conflict (a′) rescans G and opens a new attempt
        let rescan = false
        for (;;) {
          try {
            // Only our own switch leaves us holding the new generation's lease. A concurrent
            // completion must retain its terminal receipt and must not append any observations.
            if (ctx.working.head.stalePending && !rescan) {
              if ((await completedStep(revisionResume)) !== 'switched') return
              break
            }
            if (ctx.working.head.latestObservationDate === null) break
            setStage('revision_scan')
            const diffs = await completedStep(() => scanGeneration(ctx.plan))
            if (diffs.length) {
              if ((await completedStep(() => revisionStart(diffs))) !== 'switched') return
            } else if (ctx.working.head.stalePending) {
              // evidence reverted to G's bytes while an attempt is pending: finish that attempt as is
              if ((await completedStep(revisionResume)) !== 'switched') return
            }
            break
          } catch (error) {
            if (!(error instanceof RevisionRestart)) throw error
            ctx.revisionRestarts += 1
            if (ctx.revisionRestarts > MAX_REVISION_RESTARTS)
              throw new Stop('cas_conflict', error.message)
            // (a′): back on the authoritative head and G's lease, rescan G, locate with the new digest
            await completedStep(stepHeadRead)
            await completedStep(stepPlanAndLease)
            rescan = true
          }
        }
        await completedStep(stepCatchUp)
        return
      } catch (error) {
        if (!(error instanceof Restart)) throw error
        ctx.restarts += 1
        if (ctx.restarts > MAX_AUTHORITY_RESTARTS) throw new Stop('cas_conflict', error.message)
        if (ctx.lease) ctx.lease.stopHeartbeat()
      }
    }
  }

  let outcome
  try {
    await execute()
    outcome = ctx.concurrentCompletion
      ? 'resumed'
      : ctx.rows.length
        ? outcomeFromRows(ctx.rows)
        : 'up_to_date'
    if (ctx.concurrentCompletion) {
      ctx.rows = []
      ctx.detail = 'completed_by_another_run'
    } else ctx.stage = 'done'
  } catch (error) {
    if (error instanceof Stop) {
      outcome = error.outcome
      ctx.detail = error.detail
    } else if (error instanceof RunnerBug || error instanceof LeaseError) {
      outcome = 'runner_bug'
      ctx.detail = error.message
    } else {
      outcome = 'runner_bug'
      ctx.detail = `${error?.name ?? 'Error'}: ${error?.message ?? error}`
    }
    if (outcome === 'runner_bug')
      ctx.rows = ctx.rows.filter((r) => ['written', 'same_input_noop', 'resumed'].includes(r.stage))
  } finally {
    if (ctx.lease) ctx.lease.stopHeartbeat()
  }
  if (!Object.hasOwn(OUTCOME_CLASSES, outcome)) {
    ctx.detail = `unknown outcome ${outcome}`
    outcome = 'runner_bug'
  }
  finalizeRepair()

  // terminal head read (clean success only)
  let headReadback = 'not_attempted'
  let cell = ctx.headObserved ? headCell(ctx.working.head, ctx.working.versionToken) : null
  if (
    ['written', 'same_input_noop', 'resumed', 'up_to_date'].includes(outcome) &&
    !ctx.concurrentCompletion
  ) {
    let readback
    try {
      readback = await readHead()
    } catch (error) {
      readback = {
        error: {
          kind:
            error instanceof Stop && error.outcome === 'storage_unavailable' ? 'timeout' : 'schema',
        },
      }
    }
    let contains = false
    if (
      !readback.error &&
      readback.payload &&
      readback.payload.planHash !== ctx.working.head.planHash
    ) {
      try {
        contains = await chainContains(
          (await readPlan(readback.payload.planHash)).payload,
          ctx.working.head.planHash,
          async (h) => (await readPlan(h)).payload,
          CHAIN_BOUND
        )
      } catch {
        contains = false
      }
    }
    const verdict = headReadbackVerdict({
      outcome,
      working: ctx.working,
      readback,
      chainContainsWorking: contains,
    })
    headReadback = verdict.headReadback
    if (verdict.outcome) {
      outcome = verdict.outcome
      ctx.detail = verdict.detail
    }
    if (verdict.head) cell = headCell(verdict.head.head, verdict.head.versionToken)
  }
  return {
    portfolioId: pid,
    outcome,
    outcomeClass: outcomeClassWithRepair(outcome, ctx.repair),
    stage: ctx.stage,
    detail: ctx.detail,
    headObserved: ctx.headObserved,
    head: cell,
    headReadback,
    basisHead: ctx.basisHead,
    repair: ctx.repair,
    dates: ctx.rows,
  }
}
