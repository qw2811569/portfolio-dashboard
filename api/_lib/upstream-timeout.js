// @ts-check

// Canonical deadline for INTERNAL cron/storage upstream fetches (FinMind, /api/brain, signed-blob reads, etc.).
// Without a deadline a stalled TCP connection pins the cron handler open past its systemd/Vercel budget, so the
// handler NEVER reaches its failure-marker catch — the freshness marker then stays stale-green over a real
// outage. 30s sits well above normal internal latency (<5s) but bounds a true hang; call sites may override.
export const UPSTREAM_FETCH_TIMEOUT_MS = 30_000

/**
 * Merge an abort deadline into a fetch init WITHOUT dropping a caller-supplied signal. Returns a NEW init object
 * (does not mutate the argument). When the caller already passed a `signal`, both it and the timeout are honored
 * via `AbortSignal.any`, so an explicit cancellation still works AND the timeout still fires.
 *
 * @param {RequestInit} [init]
 * @param {number} [timeoutMs]
 * @returns {RequestInit}
 */
export function withUpstreamTimeout(init = {}, timeoutMs = UPSTREAM_FETCH_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  // Guard AbortSignal.any (Node ≥20) to match the repo's convention (finmind-governor.js / finmindClient.js /
  // event-calendar.js). On the guaranteed Node-20 CI floor the merge always runs; the fallback only matters if
  // the floor ever drops, where we keep the caller's own signal rather than throw.
  const signal =
    init.signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([init.signal, timeoutSignal])
      : init.signal || timeoutSignal
  return { ...init, signal }
}

/**
 * Race a promise against a wall-clock deadline, ABANDONING it on timeout. Unlike an AbortSignal, this bounds the
 * CALLER regardless of what the underlying op does — @vercel/blob's `list()` only bails on `AbortError` but
 * `AbortSignal.timeout()` rejects as `TimeoutError`, so the signal reaches the SDK yet its async-retry still
 * backs off ~1000s; only abandoning the promise bounds it end-to-end. The abandoned op keeps running in the
 * background, so use ONLY where a late completion is harmless (idempotent reads / generation-guarded CAS).
 * setTimeoutFn / clearTimeoutFn are injectable so tests drive the deadline deterministically.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} budgetMs
 * @param {string} label
 * @param {{ setTimeoutFn?: typeof setTimeout, clearTimeoutFn?: typeof clearTimeout }} [timerDeps]
 * @returns {Promise<T>}
 */
export function raceDeadline(
  promise,
  budgetMs,
  label,
  { setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}
) {
  let timer
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeoutFn(
      () => {
        reject(new Error(`${label} exceeded its ${Math.max(1, Math.round(budgetMs))}ms deadline`))
      },
      Math.max(1, budgetMs)
    )
    if (timer && typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeoutFn(timer))
}

/**
 * True when an INTERNAL API's 2xx JSON body is well-formed: a plain object carrying the expected array field.
 * Our internal JSON endpoints ALWAYS return that field on success — `/api/finmind` → `data`, `/api/brain`
 * load-holdings → `holdings` — INCLUDING a legitimately empty result (`{ data: [] }` / `{ holdings: [] }`), which
 * this predicate accepts. A 2xx whose body did not parse (a reverse-proxy/CDN returning HTML, a captcha/consent
 * page, or a truncated stream → `null`) or is missing the array is a BROKEN response, NOT valid-empty data. The
 * caller MUST treat that as a failure; silently coercing it to `[]` publishes fake-empty data and stamps a
 * stale-green freshness marker over a real upstream outage.
 *
 * @param {unknown} payload  the parsed 2xx body (or null if JSON parsing failed)
 * @param {string} arrayField  the field that must be an array on a healthy response
 * @returns {boolean}
 */
export function isHealthyInternalJson(payload, arrayField) {
  return (
    Boolean(payload) &&
    typeof payload === 'object' &&
    Array.isArray(/** @type {Record<string, unknown>} */ (payload)[arrayField])
  )
}
