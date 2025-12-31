// @ts-check
// #1390/#1393: run-owned HTTP bytes; exchanges retain their existing process-wide queues.
import { anySignal } from '../abort-signals.js'
import { DEFAULT_RETRY_PROFILES, retryWithBackoff } from '../retry-with-backoff.js'

function withSignal(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      }
    )
    if (signal.aborted) abort()
  })
}

/**
 * Only certificate adapters use this wrapper (GET, fixed headers). Keep HTTP and transport failures for
 * the rest of the run too: no burst of retries for an unhealthy source; the next run starts empty.
 * A caller cancellation (except a sent adapter TimeoutError) or an unsent attempt is not a URL failure.
 * @param {{ fetchImpl?: typeof fetch, spacingOptions?: { now?: () => number, sleep?: (ms: number) => Promise<void> } }} options
 * @param {string[]} domains
 */
function createRunFetch(
  { fetchImpl = (url, options) => fetch(url, options), spacingOptions = {} } = {},
  domains
) {
  const responses = new Map()
  /** @type {(url: Parameters<typeof fetch>[0], options?: RequestInit) => Promise<Response>} */
  return async function fetchForRun(url, options = {}) {
    // Native URL parsing: #1384's unresolved {url,start,end} still fails locally, never hits the network.
    const request = new Request(url, options)
    const host = new URL(request.url).hostname
    const signal = anySignal([request.signal, options.signal])
    if (signal?.aborted) throw signal.reason
    const domain = domains.find((domain) => host === domain || host.endsWith(`.${domain}`))
    if (!domain) return fetchImpl(url, { ...options, signal })

    const key = url instanceof Request ? url.url : String(url)
    const cacheable = request.method === 'GET'
    let pending = cacheable ? responses.get(key) : null
    const shared = Boolean(pending)
    if (!pending) {
      let sent = false
      pending = retryWithBackoff(
        async () => {
          sent = true
          const response = await fetchImpl(url, { ...options, signal })
          // Read once, rather than retaining an unread stream tee through Response.clone().
          const body = await response.arrayBuffer()
          return {
            body: response.body === null ? null : body,
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
          }
        },
        {
          ...spacingOptions,
          maxAttempts: 1,
          spacingKey: domain === 'twse.com.tw' ? 'twse' : 'tpex',
          minSpacingMs: DEFAULT_RETRY_PROFILES.singleShot.minSpacingMs,
          signal,
        }
      ).catch((error) => {
        // Register before any withSignal waiter, so live sharers see eviction before retrying.
        const adapterTimeout =
          signal?.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
        if ((!sent || (signal?.aborted && !adapterTimeout)) && responses.get(key) === pending)
          responses.delete(key)
        throw error
      })
      if (cacheable) responses.set(key, pending)
    }
    let snapshot
    try {
      snapshot = await withSignal(pending, signal)
    } catch (error) {
      if (shared && !signal?.aborted && responses.get(key) !== pending)
        return fetchForRun(url, options)
      throw error
    }
    if (signal?.aborted) throw signal.reason
    return new Response(snapshot.body, snapshot)
  }
}

/** #1390 compatibility: TPEx and other hosts still pass through this TWSE-only entry. */
export function createTwseRunFetch(options = {}) {
  return createRunFetch(options, ['twse.com.tw'])
}

/**
 * Certificate GETs use fixed headers. TPEx spacing is a conservative inference, not an official limit;
 * reuse the 1000 ms singleShot profile and the existing `tpex` queue, independently of `twse`.
 */
export function createOfficialRunFetch(options = {}) {
  return createRunFetch(options, ['twse.com.tw', 'tpex.org.tw'])
}
