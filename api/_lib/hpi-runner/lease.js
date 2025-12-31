// @ts-check
// PR-HPI-3e · plan lease (decision v28 §3.7 A; §3.5 v8).
//
//   - LEASE_MS 240 s (store exact); TAKEOVER_MARGIN_MS 30 s: a takeover needs now ≥ leaseExpiresAt + 30 s
//     (270 s < RestartSec 300 s, strict). All writers run on one host (jcv-dev) — the margin is a bound for
//     the same-host clock, not a proof against cross-host skew (§7).
//   - heartbeat: one wall-clock renewal every HEARTBEAT_MS through the single-flight chain, coalesced (at
//     most one pending tick), cleared on every terminal branch.
//   - write-before-renewal: `renewForWrite` renews INSIDE the chain slot, reads the clock AFTER the renewal
//     response, and requires remainingLease ≥ IO_TIMEOUT_MS + WRITE_MARGIN_MS (150 s); a renewal failure
//     poisons the chain with its classified reason (cas_conflict on a token conflict — the lease was taken
//     over — storage_unavailable on a transient, the bug itself otherwise).
//   - every successful plan CAS returns the runner's FENCING token; later CAS on that plan use it and never
//     re-read-and-write on failure (§3.5).

import { casPlan, LEASE_MS } from '../holdings-price-index-store.js'
import { classifyIo, IO_TIMEOUT_MS, withDeadline } from './io.js'

export const TAKEOVER_MARGIN_MS = 30_000
export const HEARTBEAT_MS = 60_000
export const WRITE_MARGIN_MS = 30_000
export const MIN_REMAINING_FOR_WRITE_MS = IO_TIMEOUT_MS + WRITE_MARGIN_MS

/** the taker's clock says the held lease expired at least TAKEOVER_MARGIN_MS ago */
export function leaseIsTakeable(plan, nowMs) {
  return nowMs >= Date.parse(plan.leaseExpiresAt) + TAKEOVER_MARGIN_MS
}

/** the plan bytes of a renewal / takeover: same identity, status, lease moved to now + 240 s, owner = runId */
export function renewedPlan(plan, runId, nowMs) {
  const updatedAt = new Date(nowMs).toISOString()
  return {
    ...plan,
    leaseOwner: runId,
    updatedAt,
    leaseExpiresAt: new Date(nowMs + LEASE_MS).toISOString(),
  }
}

export class LeaseError extends Error {
  /** @param {'plan_busy' | 'cas_conflict' | 'storage_unavailable' | 'runner_bug'} outcome */
  constructor(outcome, message, cause) {
    super(`[hpi-runner] ${message}`)
    this.name = 'LeaseError'
    this.outcome = outcome
    this.cause = cause
  }
}

/**
 * Lease state for ONE plan of ONE run. `holder` is `{ plan, versionToken }` — replaced atomically only after
 * a successful CAS. All CAS go through the run's single-flight chain.
 * @param {{ mode: string, pid: string, runId: string, chain: ReturnType<import('./io.js').createSingleFlightChain>, now?: () => number, storeOptions?: Record<string, unknown>, ioTimeoutMs?: number, casPlanImpl?: typeof casPlan }} deps
 */
export function createLease({
  mode,
  pid,
  runId,
  chain,
  now = () => Date.now(),
  storeOptions = {},
  ioTimeoutMs = IO_TIMEOUT_MS,
  casPlanImpl = casPlan,
}) {
  /** @type {{ plan: any, versionToken: string } | null} */
  let holder = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let interval = null
  let tickPending = false

  async function cas(previous, next, expectedToken, label) {
    try {
      const result = await withDeadline(
        (signal) =>
          casPlanImpl(mode, pid, previous, next, expectedToken, { ...storeOptions, signal }),
        { ms: ioTimeoutMs, signal: chain.signal, label }
      )
      return String(result.versionToken)
    } catch (error) {
      const outcome = classifyIo(error)
      if (outcome === 'cas_conflict')
        throw new LeaseError(
          'cas_conflict',
          `${label}: the plan moved under the runner's token (taken over)`,
          error
        )
      if (outcome === 'storage_unavailable')
        throw new LeaseError('storage_unavailable', `${label}: transient storage failure`, error)
      throw new LeaseError(
        'runner_bug',
        `${label}: ${/** @type {any} */ (error)?.message ?? error}`,
        error
      )
    }
  }

  return {
    get holder() {
      return holder
    },
    /** the fencing token of the last successful CAS (null before acquisition) */
    get token() {
      return holder?.versionToken ?? null
    },
    /**
     * Acquire the lease on an authoritative `{ plan, versionToken }` snapshot: own lease → renew; another
     * owner's live lease → plan_busy; expired (+ margin) → takeover. Runs inside the chain.
     */
    acquire(snapshot) {
      return chain.run(async () => {
        const { plan, versionToken } = snapshot
        if (plan.status !== 'active')
          throw new LeaseError('runner_bug', `acquire on a ${plan.status} plan`)
        const nowMs = now()
        if (plan.leaseOwner !== runId && !leaseIsTakeable(plan, nowMs))
          throw new LeaseError(
            'plan_busy',
            `plan ${plan.planHash} is leased by ${plan.leaseOwner} until ${plan.leaseExpiresAt}`
          )
        const next = renewedPlan(plan, runId, nowMs)
        const token = await cas(plan, next, versionToken, 'lease acquisition')
        holder = { plan: next, versionToken: token }
        return holder
      })
    },
    /** a heartbeat / pre-write renewal; the clock is read after dequeue, the token is the current holder's */
    renew(label = 'lease renewal') {
      return chain.run(async () => {
        if (!holder) throw new LeaseError('runner_bug', `${label} before acquisition`)
        const nowMs = now()
        const next = renewedPlan(holder.plan, runId, nowMs)
        const token = await cas(holder.plan, next, holder.versionToken, label)
        holder = { plan: next, versionToken: token }
        return holder
      })
    },
    /**
     * Write-before-renewal (§3.5 v8): renew inside the chain slot, then check remainingLease ≥ 150 s at the
     * clock AFTER the renewal response, then run `write` in the SAME slot (composite deadline for a head CAS
     * is the caller's business: pass the write as `write`). A failed renewal poisons the chain.
     * @template T
     * @param {(holder: { plan: any, versionToken: string }) => Promise<T>} write
     * @returns {Promise<T>}
     */
    withRenewalThen(write, label = 'renewal before write') {
      return chain.run(async () => {
        if (!holder) throw new LeaseError('runner_bug', `${label} before acquisition`)
        let next
        try {
          const nowMs = now()
          next = renewedPlan(holder.plan, runId, nowMs)
          const token = await cas(holder.plan, next, holder.versionToken, label)
          holder = { plan: next, versionToken: token }
        } catch (error) {
          chain.poison(/** @type {Error} */ (error))
          throw error
        }
        const remaining = Date.parse(holder.plan.leaseExpiresAt) - now()
        if (remaining < MIN_REMAINING_FOR_WRITE_MS) {
          const error = new LeaseError(
            'cas_conflict',
            `${label}: remaining lease ${remaining} ms < ${MIN_REMAINING_FOR_WRITE_MS} ms`
          )
          chain.poison(error)
          throw error
        }
        return write(holder)
      })
    },
    /** a terminal transition (active→done | active→abandoned) with the fencing token */
    transition(next, label) {
      return chain.run(async () => {
        if (!holder) throw new LeaseError('runner_bug', `${label} before acquisition`)
        const token = await cas(holder.plan, next, holder.versionToken, label)
        holder = { plan: next, versionToken: token }
        return holder
      })
    },
    /** start the coalesced heartbeat; a failed tick poisons the chain */
    startHeartbeat({
      intervalMs = HEARTBEAT_MS,
      setIntervalImpl = setInterval,
      clearIntervalImpl = clearInterval,
      onError = () => {},
    } = {}) {
      if (interval) return
      interval = setIntervalImpl(() => {
        if (tickPending || chain.poisoned) return
        tickPending = true
        this.renew('heartbeat renewal')
          .catch((error) => {
            chain.poison(error)
            onError(error)
          })
          .finally(() => {
            tickPending = false
          })
      }, intervalMs)
      this._clearInterval = clearIntervalImpl
    },
    stopHeartbeat() {
      if (interval) {
        ;(this._clearInterval ?? clearInterval)(interval)
        interval = null
      }
    },
    /** @type {typeof clearInterval | null} */
    _clearInterval: null,
  }
}
