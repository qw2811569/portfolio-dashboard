const DEFAULT_RETRY_STATUSES = Object.freeze([408, 425, 429, 500, 502, 503, 504])
const RETRY_AFTER_CAP_MS = 5000

const lastAttemptByKey = new Map()
const spacingQueueByKey = new Map()

function toFiniteNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function getStatus(value) {
  const status = toFiniteNumber(value?.status ?? value?.statusCode ?? value?.response?.status)
  return status == null ? null : status
}

function getHeader(value, name) {
  const headers = value?.headers || value?.response?.headers
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  const lower = String(name || '').toLowerCase()
  for (const [key, headerValue] of Object.entries(headers)) {
    if (String(key).toLowerCase() === lower) return headerValue
  }
  return null
}

function parseRetryAfterMs(value, now = Date.now) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)

  const dateMs = Date.parse(raw)
  if (!Number.isFinite(dateMs)) return null
  return Math.max(0, dateMs - now())
}

function getRetryAfterMs(errorOrResponse, now = Date.now) {
  const status = getStatus(errorOrResponse)
  if (status !== 429) return null
  return parseRetryAfterMs(getHeader(errorOrResponse, 'retry-after'), now)
}

export function classifyFetchFailure(errorOrResponse) {
  const status = getStatus(errorOrResponse)
  const reason = String(errorOrResponse?.reason || errorOrResponse?.code || '').toLowerCase()
  const name = String(errorOrResponse?.name || '').toLowerCase()
  const message = String(errorOrResponse?.message || errorOrResponse || '').toLowerCase()

  if (status === 429 || /throttl|rate[_ -]?limit|too many requests/.test(`${reason} ${message}`)) {
    return 'throttle'
  }
  if (status != null && status >= 500 && status <= 599) return '5xx'
  if (
    reason === 'timeout' ||
    name === 'timeouterror' ||
    name === 'aborterror' ||
    /timeout|timed out|aborted|etimedout/.test(`${reason} ${message}`)
  ) {
    return 'timeout'
  }
  if (
    reason === 'shape-mismatch' ||
    reason === 'parse-failed' ||
    name === 'syntaxerror' ||
    /shape.?mismatch|parse.?failed|unexpected token|unexpected end of json/.test(
      `${reason} ${message}`
    )
  ) {
    return 'shape-mismatch'
  }
  if (/enotfound|eai_again|dns/.test(`${reason} ${message}`)) return 'dns'
  return 'other'
}

function isRetryableDnsFailure(error) {
  const code = String(error?.code || error?.reason || '').toUpperCase()
  return code === 'EAI_AGAIN'
}

function shouldRetryByStatusOrClass(failure, options = {}) {
  const status = getStatus(failure)
  const retryStatuses = Array.isArray(options.retryStatuses)
    ? options.retryStatuses
    : DEFAULT_RETRY_STATUSES
  if (status != null) {
    if (retryStatuses.includes(status)) return true
    return status >= 500 && status <= 599 && retryStatuses.some((candidate) => candidate >= 500)
  }

  const classification = classifyFetchFailure(failure)
  if (classification === 'timeout') return options.retryTimeout !== false
  if (classification === 'dns') return isRetryableDnsFailure(failure)
  if (classification === 'shape-mismatch') return options.retryShapeMismatch === true
  return false
}

function defaultDelayMs(attempt, failure, { random = Math.random, now = Date.now } = {}) {
  const retryAfterMs = getRetryAfterMs(failure, now)
  if (retryAfterMs != null) {
    return retryAfterMs <= RETRY_AFTER_CAP_MS ? retryAfterMs : Number.POSITIVE_INFINITY
  }

  const retryIndex = Math.max(1, Number(attempt) || 1)
  const base = 1000 * 2 ** (retryIndex - 1)
  const jitter = random() * 500 * 2 ** (retryIndex - 1)
  return base + jitter
}

function createRetryProfile({
  maxAttempts,
  retryStatuses = DEFAULT_RETRY_STATUSES,
  retryTimeout = true,
  retryShapeMismatch = false,
  minSpacingMs = 1000,
} = {}) {
  return {
    maxAttempts,
    retryStatuses,
    retryTimeout,
    retryShapeMismatch,
    minSpacingMs,
    shouldRetry: (failure) =>
      shouldRetryByStatusOrClass(failure, {
        retryStatuses,
        retryTimeout,
        retryShapeMismatch,
      }),
    resolveDelayMs: defaultDelayMs,
  }
}

export const DEFAULT_RETRY_PROFILES = Object.freeze({
  singleShot: createRetryProfile({ maxAttempts: 3 }),
  range: createRetryProfile({ maxAttempts: 1, minSpacingMs: 0 }),
  interactive: createRetryProfile({
    maxAttempts: 2,
    retryStatuses: [429, 500, 502, 503, 504],
    retryTimeout: false,
  }),
})

async function waitForSpacing({ spacingKey, minSpacingMs, sleep, now }) {
  const key = String(spacingKey || '').trim()
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const spacing = Math.max(0, Number(minSpacingMs) || 0)
  if (!key || spacing <= 0) return

  const previous = spacingQueueByKey.get(key) || Promise.resolve()
  const queued = previous
    .catch(() => {})
    .then(async () => {
      const hasLastAttempt = lastAttemptByKey.has(key)
      const lastAttemptAt = lastAttemptByKey.get(key) || 0
      const delayMs = hasLastAttempt ? Math.max(0, lastAttemptAt + spacing - now()) : 0
      if (delayMs > 0) await sleep(delayMs)
      lastAttemptByKey.set(key, now())
    })

  const tail = queued.finally(() => {
    if (spacingQueueByKey.get(key) === tail) spacingQueueByKey.delete(key)
  })
  spacingQueueByKey.set(key, tail)
  await queued
}

function resolveFailureDecision({
  failure,
  attempt,
  maxAttempts,
  shouldRetry,
  resolveDelayMs,
  random,
  now,
}) {
  let retryable = typeof shouldRetry === 'function' ? shouldRetry(failure) : false
  let delayMs = 0

  if (retryable && attempt < maxAttempts) {
    const resolver = typeof resolveDelayMs === 'function' ? resolveDelayMs : defaultDelayMs
    delayMs = resolver(attempt, failure, { random, now })
    if (!Number.isFinite(delayMs) || delayMs < 0) retryable = false
  } else {
    retryable = false
  }

  return { willRetry: retryable, delayMs }
}

/** `promise`, or the caller's abort reason as soon as `signal` aborts (the promise's own outcome is then dropped) */
function untilAborted(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
    if (signal.aborted) onAbort()
  })
}

/**
 * the default backoff wait; with a signal its timer is cleared on abort instead of holding the process open — and an
 * already-aborted signal schedules no timer at all (its abort event has fired; a listener would never hear it)
 */
function defaultSleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/**
 * `signal` (optional, #15) is the CALLER's: once it has aborted — before an attempt, during one, or while waiting for
 * spacing / backoff — no further attempt starts and the wait ends at once; a failed attempt's error goes out
 * unchanged (the task saw the same signal), a wait's interruption throws the signal's reason. A spacing slot already
 * queued still runs for the other callers of the key. Without a signal the profile runs exactly as before.
 */
export async function retryWithBackoff(
  task,
  {
    maxAttempts = 3,
    shouldRetry,
    resolveDelayMs,
    sleep = defaultSleep,
    now = Date.now,
    random = Math.random,
    onFailedAttempt,
    spacingKey,
    minSpacingMs,
    signal = null,
  } = {}
) {
  const attempts = Math.max(1, Number(maxAttempts) || 1)
  // without a signal the injected `sleep` is called exactly as before (one argument)
  const backoff = (ms) => untilAborted(signal ? sleep(ms, signal) : sleep(ms), signal)

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) throw signal.reason
    await untilAborted(waitForSpacing({ spacingKey, minSpacingMs, sleep, now }), signal)
    // a cancel that lands while the spacing wait resolves must still stop the attempt (Codex R8 F1)
    if (signal?.aborted) throw signal.reason

    try {
      const result = await task({ attempt, maxAttempts: attempts })
      const decision = resolveFailureDecision({
        failure: result,
        attempt,
        maxAttempts: attempts,
        shouldRetry,
        resolveDelayMs,
        random,
        now,
      })
      if (!decision.willRetry) return result
      onFailedAttempt?.({ attempt, error: result, willRetry: true })
      await backoff(decision.delayMs)
    } catch (error) {
      // the caller cancelled: stop here, before tagging (the error may be the caller's shared reason)
      if (signal?.aborted) throw error
      if (error && typeof error === 'object') error.attempts = attempt
      const decision = resolveFailureDecision({
        failure: error,
        attempt,
        maxAttempts: attempts,
        shouldRetry,
        resolveDelayMs,
        random,
        now,
      })
      onFailedAttempt?.({ attempt, error, willRetry: decision.willRetry })
      if (!decision.willRetry) throw error
      await backoff(decision.delayMs)
    }
  }

  throw new Error('retryWithBackoff exhausted attempts unexpectedly')
}

export function _resetRetrySpacingForTest() {
  lastAttemptByKey.clear()
  spacingQueueByKey.clear()
}
