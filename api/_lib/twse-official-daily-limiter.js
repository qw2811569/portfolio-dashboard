// @ts-check
/**
 * Process-wide concurrency limiter for TWSE/TPEx single-day official
 * fetches (T86, TPEx insti/dailyTrade, valuation FCNT, margin, etc.).
 *
 * Wave 2 of the FlowBars empty-state fix (Codex Round 12 LGTM v4).
 *
 * Pre-Wave 2 each adapter could fan out its own 20-day range in
 * sequence (`for await`), and each `enrichOne` could trigger another
 * adapter — so a 20-holding portfolio dossier enrichment cold-mount
 * produced ~400 sequential TWSE T86 calls. With `MAX_CONCURRENT_FINMIND=3`
 * gating the browser side and ~1.5s/call upstream latency, the active
 * drawer code's institutional fetch sat ~57s deep in the queue and
 * the browser aborted the request before any data arrived.
 *
 * This limiter provides a **process-wide cap** so that bounded
 * range fan-out (Wave 3) plus per-day all-stock singleflight (T86 +
 * TPEx) cannot burst TWSE/TPEx with N × M concurrent daily requests
 * when multiple route handlers fire simultaneously.
 *
 * **Handoff pattern (Codex Round 8/10 critical fix):** when `release()`
 * sees a pending waiter, it transfers the slot directly (`next()` is
 * called WITHOUT decrementing `inFlight`). Pre-fix design decremented
 * before resolving the pending promise, leaving a brief window in
 * which a new `acquire()` caller could read the decremented count
 * (`if (inFlight < MAX)`) and increment past the cap — the pending
 * resolver would then also run `inFlight += 1`, exceeding the limit.
 * With handoff the slot reservation is atomic per release/acquire pair.
 *
 * **Priority queue (Codex Round 10 critical fix):** active drawer code
 * requests should not queue behind background enrichment batch
 * requests. The high-priority pending queue is drained first on
 * release; concurrency cap is shared across both queues so total
 * upstream pressure stays bounded.
 */

const DEFAULT_MAX_OFFICIAL_DAILY_IN_FLIGHT = 4

function resolveCap() {
  const raw = Number(globalThis.process?.env?.TWSE_OFFICIAL_DAILY_MAX_IN_FLIGHT)
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MAX_OFFICIAL_DAILY_IN_FLIGHT
  return Math.max(1, Math.min(Math.floor(raw), 32))
}

const MAX_OFFICIAL_DAILY_IN_FLIGHT = resolveCap()

let inFlight = 0
/** @type {Array<() => void>} */
const highPriorityPending = []
/** @type {Array<() => void>} */
const normalPending = []

/**
 * Acquire a slot from the process-wide cap. Returns a Promise that
 * resolves when a slot is available. With `priority: 'active'` the
 * caller is enqueued ahead of background fetches.
 *
 * @param {{ priority?: 'active' | 'normal' }} [options]
 * @returns {Promise<void>}
 */
export function acquireOfficialDailySlot({ priority = 'normal' } = {}) {
  return new Promise((resolve) => {
    if (inFlight < MAX_OFFICIAL_DAILY_IN_FLIGHT) {
      inFlight += 1
      resolve()
      return
    }
    if (priority === 'active') highPriorityPending.push(resolve)
    else normalPending.push(resolve)
  })
}

/**
 * Release a slot. If there is a pending waiter, the slot is handed
 * off to it directly — `inFlight` is unchanged. Otherwise `inFlight`
 * decrements.
 */
export function releaseOfficialDailySlot() {
  const next = highPriorityPending.shift() || normalPending.shift()
  if (next) {
    next()
    return
  }
  inFlight = Math.max(0, inFlight - 1)
}

/**
 * Test-only reset. Drains both pending queues and zeros `inFlight`.
 * Tests MUST call this in `beforeEach` to avoid cross-test pollution.
 */
export function _resetOfficialDailyLimiterForTest() {
  inFlight = 0
  highPriorityPending.length = 0
  normalPending.length = 0
}

/**
 * Test-only state probe. Returns a snapshot so tests can assert
 * concurrency invariants (max in-flight, queue depths) without
 * touching module internals.
 */
export function _getOfficialDailyLimiterStateForTest() {
  return {
    inFlight,
    maxInFlight: MAX_OFFICIAL_DAILY_IN_FLIGHT,
    highPriorityDepth: highPriorityPending.length,
    normalDepth: normalPending.length,
  }
}

export const _MAX_OFFICIAL_DAILY_IN_FLIGHT_FOR_TEST = MAX_OFFICIAL_DAILY_IN_FLIGHT
