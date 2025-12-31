// @ts-check
// PR-HPI-3e · bounded I/O for the runner (decision v28 §3.7 A / B).
//
//   - withDeadline: every external I/O runs under one absolute deadline (§3.1: 120 s) and the caller's
//     signal; the deadline ABORTS the underlying call (PR-HPI-3d plumbing), it does not just race a timer.
//   - classifyIo: the §3.1 I/O boundary — a recognisable transient (ENOTFOUND / ETIMEDOUT / ECONNRESET /
//     EAI_AGAIN / HTTP 5xx / 429 / AbortError) is `storage_unavailable` (class 2); a version-token conflict
//     is `cas_conflict`; anything else is the caller's bug (class 1, not retried).
//   - createSingleFlightChain: the fencing chain (§3.5 v8) — heartbeat renewals and observation writes
//     queue behind one another so only one plan CAS is in flight; a poisoned chain rejects every later
//     job with the FIRST classified failure and aborts the shared signal.

import { SecurityMasterContractError } from '../adapters/security-master.js'
import { classifyStorageError } from '../holdings-price-index-store.js'

export const IO_TIMEOUT_MS = 120_000

export class IoTimeoutError extends Error {
  constructor(label, ms) {
    super(`[hpi-runner] ${label} exceeded ${ms} ms`)
    this.name = 'IoTimeoutError'
    this.code = 'ETIMEDOUT'
  }
}

/**
 * Run `fn(signal)` under an absolute deadline composed with `parentSignal`. On the deadline the composite
 * signal is aborted (so a transport that honours it tears its socket down) and the returned promise rejects
 * with IoTimeoutError (code ETIMEDOUT → storage_unavailable). The timer is cleared when `fn` settles.
 *
 * `preservePermanentSourceContract` (default false; #15, decision 2026-10-03) is for the envelope compose ONLY: a
 * rejection that is itself a `SecurityMasterContractError` (a permanent source failure the security master had
 * already observed when the deadline aborted it) is kept instead of becoming IoTimeoutError. Both conditions are
 * needed — every other caller, and every other rejection on this one, keeps the timeout mapping.
 * @template T
 * @param {(signal: AbortSignal) => Promise<T>} fn
 * @param {{ ms?: number, signal?: AbortSignal | null, label?: string, preservePermanentSourceContract?: boolean }} [options]
 * @returns {Promise<T>}
 */
export async function withDeadline(
  fn,
  { ms = IO_TIMEOUT_MS, signal = null, label = 'io', preservePermanentSourceContract = false } = {}
) {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onParentAbort, { once: true })
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new IoTimeoutError(label, ms))
  }, ms)
  try {
    return await fn(controller.signal)
  } catch (error) {
    if (
      timedOut &&
      !(preservePermanentSourceContract && error instanceof SecurityMasterContractError)
    )
      throw new IoTimeoutError(label, ms)
    throw error
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onParentAbort)
  }
}

export const VERSION_CONFLICT_CODES = new Set(['VERSION_CONFLICT'])

/**
 * §3.1 I/O boundary classification for the runner: 'storage_unavailable' | 'cas_conflict' | null (bug).
 * @param {unknown} error
 * @returns {'storage_unavailable' | 'cas_conflict' | null}
 */
export function classifyIo(error) {
  const code = String(/** @type {any} */ (error)?.code ?? '')
  if (VERSION_CONFLICT_CODES.has(code)) return 'cas_conflict'
  if (/** @type {any} */ (error)?.name === 'IoTimeoutError') return 'storage_unavailable'
  return classifyStorageError(error)
}

/**
 * One queue for every plan CAS of a run (heartbeat renewals AND observation writes). `run(job)` executes
 * `job()` after every earlier job settled; the job receives nothing from the queue — it must read the clock
 * and the latest token itself AFTER dequeue (§3.7 A: no captured `now` / token from enqueue time).
 * `poison(error)` makes every later `run` reject with that error and aborts `signal`; in-flight jobs see the
 * aborted signal through their own I/O.
 */
export function createSingleFlightChain() {
  const controller = new AbortController()
  let tail = Promise.resolve()
  /** @type {Error | null} */
  let poisoned = null
  return {
    signal: controller.signal,
    get poisoned() {
      return poisoned
    },
    /**
     * @template T
     * @param {() => Promise<T>} job
     * @returns {Promise<T>}
     */
    run(job) {
      const next = tail.then(() => {
        if (poisoned) throw poisoned
        return job()
      })
      tail = next.then(
        () => undefined,
        () => undefined
      )
      return next
    },
    /** @param {Error} error */
    poison(error) {
      if (poisoned) return
      poisoned = error
      controller.abort(error)
    },
  }
}
