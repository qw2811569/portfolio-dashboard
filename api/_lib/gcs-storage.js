import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Storage } from '@google-cloud/storage'

// the SDK's own `mime` (its nested dependency, resolved from the SDK's directory): the signal path infers a
// missing contentType from the object key exactly as `File#createWriteStream` does (Codex R4)
const sdkRequire = createRequire(import.meta.url)
const sdkMime = sdkRequire(
  sdkRequire.resolve('mime', { paths: [path.dirname(sdkRequire.resolve('@google-cloud/storage'))] })
)

let storageClient = null

const DEFAULT_GCS_SDK_MAX_RETRIES = 2
const DEFAULT_GCS_SDK_TOTAL_TIMEOUT_SECONDS = 8
const DEFAULT_GCS_SDK_REQUEST_TIMEOUT_MS = 5000

function getProjectId() {
  return String(process.env.GCS_PROJECT || '').trim() || undefined
}

export function readPositiveNumberEnv(name, fallback, env = process.env) {
  const raw = String(env[name] || '').trim()
  if (!raw) return fallback

  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function readPositiveIntegerEnv(name, fallback, env = process.env) {
  return Math.max(1, Math.floor(readPositiveNumberEnv(name, fallback, env)))
}

function createStorageOptions() {
  return {
    retryOptions: {
      autoRetry: true,
      maxRetries: readPositiveIntegerEnv('GCS_SDK_MAX_RETRIES', DEFAULT_GCS_SDK_MAX_RETRIES),
      totalTimeout: readPositiveNumberEnv(
        'GCS_SDK_TOTAL_TIMEOUT_SECONDS',
        DEFAULT_GCS_SDK_TOTAL_TIMEOUT_SECONDS
      ),
    },
    timeout: readPositiveIntegerEnv(
      'GCS_SDK_REQUEST_TIMEOUT_MS',
      DEFAULT_GCS_SDK_REQUEST_TIMEOUT_MS
    ),
    // the SDK option, present only when env is exactly '1' (an endpoint that checks auth; the transport
    // witness): both transports then authenticate against a custom endpoint the same way. Absent otherwise,
    // so the production constructor options are byte-for-byte the pre-3d ones.
    ...(process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT === '1'
      ? { useAuthWithCustomEndpoint: true }
      : {}),
  }
}

function getStorageClient() {
  if (storageClient) return storageClient

  const projectId = getProjectId()
  const storageOptions = {
    ...createStorageOptions(),
    ...(projectId ? { projectId } : {}),
  }
  storageClient = new Storage(storageOptions)
  return storageClient
}

/** test-only: the SDK client whose retryOptions the signal path mirrors */
export function __storageClientForTest() {
  return getStorageClient()
}

function getBucket(bucketName) {
  const normalizedBucketName = String(bucketName || '').trim()
  if (!normalizedBucketName) {
    throw new Error('[gcs-storage] bucket name is required')
  }

  return getStorageClient().bucket(normalizedBucketName)
}

function isPermissionError(error) {
  return error?.code === 401 || error?.code === 403
}

function isRetryableNetworkError(error) {
  if (!error) return false
  if (typeof error?.code === 'number' && error.code >= 500) return true

  const candidates = [error.code, error.name, error.message]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase())

  return candidates.some((value) =>
    [
      'econnreset',
      'etimedout',
      'timeout',
      'network',
      'socket hang up',
      'service unavailable',
      'internal error',
      'backend error',
      'unavailable',
    ].some((needle) => value.includes(needle))
  )
}

function normalizeGcsError(error, bucketName, key) {
  if (error?.code === 404) return null
  if (isPermissionError(error)) throw error

  if (isRetryableNetworkError(error)) {
    const wrapped = new Error(
      `[gcs-storage] transient failure for gs://${bucketName}/${key}; retry suggested: ${error?.message || error}`
    )
    wrapped.cause = error
    // the top-level shape must still say WHAT was transient (Codex R14): consumers classify on
    // `code` / `status` of the error they catch, not on the cause chain — an HTTP 503 or ETIMEDOUT that
    // arrives as a bare wrapper is not "storage unavailable" to them, it is "unknown"
    for (const field of ['code', 'status', 'statusCode'])
      if (error?.[field] !== undefined) wrapped[field] = error[field]
    throw wrapped
  }

  throw error
}

function normalizeLastModified(value) {
  if (!value) return null
  const lastModified = new Date(value)
  return Number.isNaN(lastModified.getTime()) ? null : lastModified
}

function normalizeSize(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null
}

function normalizeIfGenerationMatch(value) {
  if (value == null) return undefined
  if (value === 0 || Number.isFinite(Number(value))) {
    return Number(value)
  }
  throw new Error(`[gcs-storage] ifGenerationMatch must be a number; received "${value}"`)
}

function createReadResult(metadata, body) {
  return {
    body,
    etag: metadata.etag || null,
    contentType: metadata.contentType || null,
    generation: metadata.generation || null,
  }
}

function createWriteResult(metadata, bucketName, key, opts = {}) {
  return {
    key,
    bucketName,
    contentType: metadata.contentType || opts.contentType || null,
    cacheControl: metadata.cacheControl || opts.cacheControl || null,
    public: Boolean(opts.public),
    etag: metadata.etag || null,
    generation: metadata.generation || null,
  }
}

function createConditionFailedError(bucketName, key, error) {
  const conditionFailed = new Error(
    `[gcs-storage] precondition failed for gs://${bucketName}/${key}`
  )
  conditionFailed.name = 'ConditionFailed'
  conditionFailed.code = 'PRECONDITION_FAILED'
  conditionFailed.status = 412
  conditionFailed.cause = error
  return conditionFailed
}

// ---------- cancellable I/O (HPI decision §8 / v27, PR-HPI-3d) ----------
//
// The GCS client (7.x) takes no AbortSignal, and destroying the stream it hands out does NOT tear the HTTP
// request down (teeny-request keeps the multipart body open; Codex R2 replay + probe: the server never sees
// the request close). So there are two transports:
//   - WITHOUT a signal: the SDK's own `download()` / `save()` / `getMetadata()` — `save()` carries the SDK's
//     bounded retry for preconditioned writes and every existing caller keeps its call shape; a write result
//     comes from the upload response on both transports, `getMetadata()` only serves reads;
//   - WITH a signal: the GCS JSON API directly through Node's http(s) client, whose AbortSignal destroys the
//     socket at once (undici's fetch does not, once the body is handed to the socket — probed). Auth is the SDK
//     client's own request authorization (`authClient.getRequestHeaders`, so a quota project's
//     `x-goog-user-project` travels too; initial credential acquisition failure → no GCS request); the SDK request timeout is
//     applied as the SDK does it (absolute deadlines for headers and body, not an idle timer); a missing
//     contentType is inferred from the key with the SDK's own `mime`.
//     Auth comes from the SDK client's own auth client (skipped for a custom endpoint, as the SDK does), the
//     endpoints are the client's `baseUrl` / `apiEndpoint`, errors carry the HTTP status as `code` (the shape
//     `normalizeGcsError` / the 412 / 404 branches already read), a preconditioned write keeps the SDK's
//     retry policy (its retryOptions drive an abort-aware loop; no request is opened once aborted), and the
//     upload carries `md5Hash` so the server rejects a corrupted body.
// What an abort proves and what it does not (v27; witnessed against a real transport in
// tests/api/gcs-storage.transport.test.js):
//   - abort BEFORE the request body is complete: the server never receives the end of the body, so it has
//     nothing it could commit;
//   - abort AFTER the body was fully sent but before the response arrived: completion is AMBIGUOUS — the
//     server may already have committed the object. The caller gets AbortError and must treat the object as
//     neither absent nor present; the next decision needs an authoritative read-back (the HPI store's
//     create-only / CAS read-backs are exactly that). Nothing here claims "an aborted write never commits".
//   - a signal that is already aborted throws before any request is made.

/** the SDK's IdempotencyStrategy enum values (pinned by tests/api/gcs-storage.transport.test.js) */
const IDEMPOTENCY_RETRY_ALWAYS = 0
const IDEMPOTENCY_RETRY_CONDITIONAL = 1
const IDEMPOTENCY_RETRY_NEVER = 2

export function createAbortError(bucketName, key, phase) {
  const error = new Error(`[gcs-storage] ${phase} aborted for gs://${bucketName}/${key}`)
  error.name = 'AbortError'
  // @ts-ignore typed for callers
  error.code = 'ABORT_ERR'
  return error
}

function throwIfAborted(signal, bucketName, key, phase) {
  if (signal?.aborted) throw createAbortError(bucketName, key, phase)
}

/** an abort-aware sleep: resolves after `ms`, rejects with the abort error as soon as the signal fires */
function sleepAbortable(ms, signal, bucketName, key, phase) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError(bucketName, key, phase))
      return
    } // never sleep on an aborted signal
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError(bucketName, key, phase))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The SDK's own retry policy for a write, read from the client (`file.save()` applies the same rule: retry
 * only when the idempotency strategy allows it for this precondition). A client without retryOptions retries
 * nothing.
 */
function writeRetryPolicy(ifGenerationMatch) {
  const retryOptions = getStorageClient().retryOptions
  if (!retryOptions || retryOptions.autoRetry === false) return { maxRetries: 0 }
  const strategy = retryOptions.idempotencyStrategy ?? IDEMPOTENCY_RETRY_CONDITIONAL
  const retryable =
    strategy === IDEMPOTENCY_RETRY_ALWAYS ||
    (strategy === IDEMPOTENCY_RETRY_CONDITIONAL && ifGenerationMatch != null)
  if (!retryable || strategy === IDEMPOTENCY_RETRY_NEVER) return { maxRetries: 0 }
  const positive = (value, fallback) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  return {
    maxRetries:
      Number.isSafeInteger(retryOptions.maxRetries) && retryOptions.maxRetries > 0
        ? retryOptions.maxRetries
        : 0,
    retryDelayMultiplier: positive(retryOptions.retryDelayMultiplier, 2),
    maxRetryDelayMs: positive(retryOptions.maxRetryDelay, 64) * 1000,
    totalTimeoutMs: positive(retryOptions.totalTimeout, 600) * 1000,
    retryableErrorFn:
      typeof retryOptions.retryableErrorFn === 'function'
        ? retryOptions.retryableErrorFn
        : () => false,
  }
}

// --- the direct JSON API transport (signal path only) ---

const trimSlashes = (value) => String(value || '').replace(/\/+$/u, '')

/** The SDK skips auth only for a custom endpoint without `useAuthWithCustomEndpoint`. */
export function needsStorageAuth(storage = getStorageClient()) {
  return !storage.customEndpoint || storage.useAuthWithCustomEndpoint
}

function normalizedAuthHeaders(raw) {
  const entries =
    typeof raw?.entries === 'function' ? [...raw.entries()] : Object.entries(raw || {})
  return Object.fromEntries(entries.map(([name, value]) => [String(name).toLowerCase(), value]))
}

/** Fail before the first SDK I/O when initial ADC discovery or token acquisition cannot authorize it. */
async function preflightSdkAuthorization(url) {
  const storage = getStorageClient()
  if (!needsStorageAuth(storage)) return
  const headers = normalizedAuthHeaders(await storage.authClient.getRequestHeaders(url.toString()))
  if (!String(headers.authorization || '').trim())
    throw new Error('[gcs-storage] request authorization returned no Authorization header')
}

/**
 * The SDK's request authorization, not just a bearer token (Codex R4): `authClient.getRequestHeaders(url)`
 * is what `authorizeRequest` merges into every SDK request — Authorization plus the credential's shared
 * headers (`x-goog-user-project` for a quota project). A custom endpoint gets no auth unless
 * `useAuthWithCustomEndpoint`, as the SDK does. Initial credential acquisition failure prevents this
 * direct JSON API request. SDK operations separately preflight their first I/O; later SDK requests
 * still use the SDK's own authorization and are outside that preflight guarantee.
 */
async function authorizationHeaders(url, signal, bucketName, key, phase) {
  const storage = getStorageClient()
  if (!needsStorageAuth(storage)) return {}
  // Initial credential acquisition failure throws here before this direct JSON API request. The library's own token
  // request (metadata server / OAuth refresh) has no cancel handle: an abort releases THIS caller at once
  // (AbortError, no GCS request, and a token that arrives later is dropped), but that request itself runs
  // to its own end (v27 (f); the runner's process boundary bounds it).
  const raw = await abortable(
    storage.authClient.getRequestHeaders(url.toString()),
    signal,
    bucketName,
    key,
    phase
  )
  return normalizedAuthHeaders(raw)
}

/** race a promise with the signal: on abort the caller is released and the late result is dropped */
function abortable(promise, signal, bucketName, key, phase) {
  if (!signal) return promise
  throwIfAborted(signal, bucketName, key, phase)
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError(bucketName, key, phase))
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
  })
}

function objectUrl(bucketName, key, query = {}) {
  const url = new URL(
    `${trimSlashes(getStorageClient().baseUrl)}/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(key)}`
  )
  for (const [name, value] of Object.entries(query))
    if (value != null) url.searchParams.set(name, String(value))
  return url
}

/** Acquire the exact SDK request authorization used by the JSON API transport before any HPI store I/O. */
export async function acquireRequestAuthorization({ bucketName, signal } = {}) {
  const bucket = getBucket(bucketName)
  const storage = getStorageClient()
  if (!needsStorageAuth(storage))
    throw new Error('[gcs-storage] custom endpoint does not acquire request authorization')
  const headers = await authorizationHeaders(
    objectUrl(bucket.name, 'hpi-credential-preflight'),
    signal,
    bucket.name,
    'hpi-credential-preflight',
    'authorization'
  )
  if (!headers.authorization)
    throw new Error('[gcs-storage] request authorization returned no Authorization header')
  return true
}

function uploadUrl(bucketName, key, ifGenerationMatch) {
  const url = new URL(
    `${trimSlashes(getStorageClient().apiEndpoint)}/upload/storage/v1/b/${encodeURIComponent(bucketName)}/o`
  )
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('name', key)
  if (ifGenerationMatch != null)
    url.searchParams.set('ifGenerationMatch', String(ifGenerationMatch))
  return url
}

/** transport failures → the codes the rest of this module classifies (AbortError, ECONNRESET, ETIMEDOUT, …) */
function normalizeTransportFailure(error, bucketName, key, phase) {
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR')
    return createAbortError(bucketName, key, phase)
  return error
}

/**
 * One JSON API request over Node's own http(s) client with the caller's AbortSignal: an abort destroys the
 * socket at once (Node's ClientRequest semantics), which is what makes the transport cancellable. Redirects
 * are followed the way the SDK's transport (node-fetch 2.x) follows them (Codex R6: the JSON API documents
 * `303 mediaDownloadRedirect` for `alt=media`): at most MAX_REDIRECTS hops; 303 — and 301/302 on POST —
 * become GET without body (content-length dropped, content-type kept), 307/308 keep method and body;
 * the sensitive headers (authorization, www-authenticate, cookie, cookie2) are dropped when the hop leaves the
 * host (node-fetch's domain-or-subdomain rule) or changes protocol, other shared headers travel on; an empty
 * Location is a redirect to the current URL; a redirect is followed as soon as its headers arrive (the previous response is discarded, as
 * node-fetch does); each hop gets its own two absolute deadlines and re-checks the signal.
 */
const MAX_REDIRECTS = 20
// node-fetch 2.x strips exactly these when a redirect leaves the domain or changes protocol; every other shared
// header (x-goog-user-project, the quota project) travels on (Codex R10)
const SENSITIVE_HEADERS = new Set(['authorization', 'www-authenticate', 'cookie', 'cookie2'])
/** node-fetch 2.x `isDomainOrSubdomain`: the redirect target keeps credentials only on the same host or a subdomain of it */
function sameDomainOrSubdomain(destination, original) {
  const dest = destination.hostname
  const orig = original.hostname
  return dest === orig || dest.endsWith(`.${orig}`)
}
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
async function requestJsonApi(
  url,
  { method, headers = {}, body = null },
  signal,
  bucketName,
  key,
  phase
) {
  throwIfAborted(signal, bucketName, key, phase)
  let auth = await authorizationHeaders(url, signal, bucketName, key, phase)
  let current = { url, method, headers, body }
  for (let hop = 0; ; hop += 1) {
    throwIfAborted(signal, bucketName, key, phase)
    const response = await requestOnce(
      current.url,
      { method: current.method, headers: { ...auth, ...current.headers }, body: current.body },
      signal,
      bucketName,
      key,
      phase
    )
    const location = response.headers.location
    if (!REDIRECT_STATUSES.has(response.status) || location == null) return response // an EMPTY Location is a redirect to the current URL (node-fetch), bounded by MAX_REDIRECTS
    if (hop >= MAX_REDIRECTS) {
      const error = new Error(
        `[gcs-storage] ${phase} for gs://${bucketName}/${key} exceeded ${MAX_REDIRECTS} redirects`
      )
      // @ts-ignore typed for callers
      error.code = 'MAX_REDIRECTS'
      throw error
    }
    const next = new URL(location, current.url)
    const toGet =
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && current.method === 'POST')
    if (!sameDomainOrSubdomain(next, current.url) || next.protocol !== current.url.protocol)
      auth = Object.fromEntries(
        Object.entries(auth).filter(([name]) => !SENSITIVE_HEADERS.has(name))
      ) // credentials are dropped when the domain OR the protocol changes (port does not count); the rest stays
    current = {
      url: next,
      method: toGet ? 'GET' : current.method,
      headers: toGet
        ? Object.fromEntries(
            Object.entries(current.headers).filter(([name]) => !/^content-length$/iu.test(name))
          )
        : current.headers, // node-fetch drops only content-length here
      body: toGet ? null : current.body,
    }
  }
}

/** one HTTP exchange: absolute deadlines for the response headers and for the body, socket destroyed on abort */
function requestOnce(url, { method, headers, body }, signal, bucketName, key, phase) {
  const transport = url.protocol === 'https:' ? https : http
  // the SDK's request timeout is two ABSOLUTE deadlines (node-fetch: one for the response headers, one for
  // consuming the body), not a socket idle timeout — a slow drip must not extend it (Codex R4)
  const timeoutMs = readPositiveIntegerEnv(
    'GCS_SDK_REQUEST_TIMEOUT_MS',
    DEFAULT_GCS_SDK_REQUEST_TIMEOUT_MS
  )
  return new Promise((resolve, reject) => {
    const timers = []
    const clearTimers = () => {
      for (const timer of timers.splice(0)) clearTimeout(timer)
    }
    const fail = (error) => {
      clearTimers()
      reject(normalizeTransportFailure(error, bucketName, key, phase))
    }
    const timeoutError = (stage) =>
      Object.assign(
        new Error(
          `[gcs-storage] ${phase} ${stage} timed out after ${timeoutMs} ms for gs://${bucketName}/${key}`
        ),
        { code: 'ETIMEDOUT' }
      )
    const request = transport.request(url, { method, headers, signal }, (response) => {
      clearTimers()
      if (REDIRECT_STATUSES.has(response.statusCode || 0) && response.headers.location != null) {
        // a redirect is decided by its headers: node-fetch follows without consuming the body, so this hop's
        // body — which may never arrive — cannot hold the request (Codex R8)
        response.resume()
        request.destroy()
        resolve({
          status: response.statusCode || 0,
          headers: response.headers,
          body: Buffer.alloc(0),
          redirected: true,
        })
        return
      }
      timers.push(setTimeout(() => request.destroy(timeoutError('response body')), timeoutMs))
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.once('error', fail)
      response.once('end', () => {
        clearTimers()
        resolve({
          status: response.statusCode || 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        })
      })
    })
    timers.push(setTimeout(() => request.destroy(timeoutError('response headers')), timeoutMs))
    request.once('error', fail)
    request.end(body)
  })
}

/** a non-2xx response as the error shape the SDK produces: numeric `code` = HTTP status, `errors` from the body */
function apiResponseError({ status, body }, bucketName, key, phase) {
  let parsed = null
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    parsed = null
  }
  const message = parsed?.error?.message ? `: ${parsed.error.message}` : ''
  const error = new Error(
    `[gcs-storage] ${phase} failed for gs://${bucketName}/${key}: HTTP ${status}${message}`
  )
  // @ts-ignore SDK-shaped fields
  error.code = status
  // @ts-ignore
  error.status = status
  // @ts-ignore
  error.errors = Array.isArray(parsed?.error?.errors) ? parsed.error.errors : []
  return error
}

async function fetchJsonApi(url, init, signal, bucketName, key, phase) {
  const response = await requestJsonApi(url, init, signal, bucketName, key, phase)
  if (response.status < 200 || response.status >= 300)
    throw apiResponseError(response, bucketName, key, phase)
  return response
}

async function readMetadataWithSignal(bucketName, key, signal) {
  const response = await fetchJsonApi(
    objectUrl(bucketName, key),
    { method: 'GET' },
    signal,
    bucketName,
    key,
    'read'
  )
  return JSON.parse(response.body.toString('utf8'))
}

async function readBodyWithSignal(bucketName, key, generation, signal) {
  const response = await fetchJsonApi(
    objectUrl(bucketName, key, { alt: 'media', generation }),
    { method: 'GET' },
    signal,
    bucketName,
    key,
    'read'
  )
  return response.body
}

/** one multipart (metadata + media) upload attempt; the response IS the object's metadata */
async function uploadOnceWithSignal(
  bucketName,
  key,
  body,
  { contentType, cacheControl, ifGenerationMatch },
  signal
) {
  const media = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  const inferredContentType = contentType || sdkMime.getType(key) || undefined // as File#createWriteStream infers it
  const metadata = {
    name: key,
    ...(inferredContentType ? { contentType: inferredContentType } : {}),
    ...(cacheControl ? { cacheControl } : {}),
    md5Hash: createHash('md5').update(media).digest('base64'),
  }
  const boundary = `jcv-gcs-${randomUUID()}`
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\ncontent-type: ${inferredContentType || 'application/octet-stream'}\r\n\r\n`,
      'utf8'
    ),
    media,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ])
  const response = await fetchJsonApi(
    uploadUrl(bucketName, key, ifGenerationMatch),
    {
      method: 'POST',
      headers: {
        'content-type': `multipart/related; boundary=${boundary}`,
        'content-length': String(payload.length),
      },
      body: payload,
    },
    signal,
    bucketName,
    key,
    'write'
  )
  return JSON.parse(response.body.toString('utf8'))
}

function writeStreamOptions({ contentType, cacheControl, ifGenerationMatch }) {
  return {
    resumable: false,
    metadata: {
      ...(contentType ? { contentType } : {}),
      ...(cacheControl ? { cacheControl } : {}),
    },
    ...(ifGenerationMatch != null
      ? {
          preconditionOpts: {
            ifGenerationMatch,
          },
        }
      : {}),
  }
}

async function readGcsFile(bucketName, key, { signal } = {}) {
  throwIfAborted(signal, bucketName, key, 'read')
  // Read the metadata first, then PIN the body download to that exact generation. A parallel
  // getMetadata()+download() can interleave with a concurrent write and pair an old body with a new generation
  // token (or vice versa), which would make a downstream compare-and-swap decide on an inconsistent snapshot.
  if (signal) {
    const metadata = await readMetadataWithSignal(bucketName, key, signal)
    const body = await readBodyWithSignal(bucketName, key, metadata.generation || null, signal)
    return createReadResult(metadata, body)
  }
  const file = getBucket(bucketName).file(key)
  await preflightSdkAuthorization(objectUrl(bucketName, key))
  const [metadata] = await file.getMetadata()
  const generation = metadata.generation || null
  const [body] = await (generation
    ? getBucket(bucketName).file(key, { generation }).download()
    : file.download())
  return createReadResult(metadata, body)
}

async function writeGcsFile(bucketName, key, body, opts = {}) {
  const signal = opts.signal
  throwIfAborted(signal, bucketName, key, 'write')
  const contentType = String(opts.contentType || '').trim() || undefined
  const cacheControl = String(opts.cacheControl || '').trim() || undefined
  const ifGenerationMatch = normalizeIfGenerationMatch(opts.ifGenerationMatch)
  const result = { contentType, cacheControl, public: opts.public }

  if (signal) {
    const policy = writeRetryPolicy(ifGenerationMatch)
    const startedAt = Date.now()
    for (let attempt = 0; ; attempt += 1) {
      try {
        const metadata = await uploadOnceWithSignal(
          bucketName,
          key,
          body,
          { contentType, cacheControl, ifGenerationMatch },
          signal
        )
        return createWriteResult(metadata, bucketName, key, result)
      } catch (error) {
        const elapsedMs = Date.now() - startedAt
        if (
          attempt >= policy.maxRetries ||
          elapsedMs >= policy.totalTimeoutMs ||
          !policy.retryableErrorFn(error)
        ) {
          throw error
        }
        const delayMs = Math.min(
          policy.maxRetryDelayMs,
          1000 * policy.retryDelayMultiplier ** attempt
        )
        await sleepAbortable(delayMs, signal, bucketName, key, 'write')
      }
    }
  }

  const file = getBucket(bucketName).file(key)
  await preflightSdkAuthorization(uploadUrl(bucketName, key, ifGenerationMatch))
  await file.save(body, writeStreamOptions({ contentType, cacheControl, ifGenerationMatch }))
  // The version token must be the generation THIS upload created. The SDK keeps the upload response on
  // `file.metadata`; a separate getMetadata() here would report whatever another writer committed since, and
  // the caller's next compare-and-swap on that token would pass and overwrite that writer (#1119).
  const written = createWriteResult(file.metadata || {}, bucketName, key, result)
  // Without a generation the token is unknown: a CAS caller must not go on as if it had one. An unconditioned
  // write is already stored and no CAS uses its token, so it stays a success with generation null (the migrate
  // scripts' force mode compares it with a read-back; a null skips that and leaves their content hash check).
  if (ifGenerationMatch != null && !written.generation) {
    throw new Error(
      `[gcs-storage] conditional write did not return a generation for gs://${bucketName}/${key}`
    )
  }
  return written
}

export async function gcsRead(bucketName, key, { signal } = {}) {
  try {
    return await readGcsFile(bucketName, key, { signal })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    const normalized = normalizeGcsError(error, bucketName, key)
    if (normalized === null) return null
    throw normalized
  }
}

export async function gcsReadWithVersion(bucketName, key, { signal } = {}) {
  const result = await gcsRead(bucketName, key, { signal })
  if (!result) return null

  return {
    body: result.body,
    contentType: result.contentType,
    generation: result.generation,
  }
}

export async function gcsWrite(bucketName, key, body, opts = {}) {
  try {
    return await writeGcsFile(bucketName, key, body, opts)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    // A 404 on a WRITE (misconfigured bucket / missing object path) is a real failure, NOT "success with no
    // metadata" — silently returning null here would let a caller mark a refresh completed with no artifact
    // written. Only a READ 404 (missing object) may normalize to null.
    if (error?.code === 404) {
      throw new Error(`[gcs-storage] write failed (404 not found) for gs://${bucketName}/${key}`)
    }
    const normalized = normalizeGcsError(error, bucketName, key)
    if (normalized === null) return null
    throw normalized
  }
}

export async function gcsWriteIfGeneration(bucketName, key, body, expectedGeneration, opts = {}) {
  try {
    return await writeGcsFile(bucketName, key, body, {
      ...opts,
      ifGenerationMatch: expectedGeneration,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    if (error?.code === 412) {
      throw createConditionFailedError(bucketName, key, error)
    }
    // As with gcsWrite: a 404 on a conditional write is a real failure, not a silent no-op.
    if (error?.code === 404) {
      throw new Error(`[gcs-storage] write failed (404 not found) for gs://${bucketName}/${key}`)
    }
    const normalized = normalizeGcsError(error, bucketName, key)
    if (normalized === null) return null
    throw normalized
  }
}

export async function gcsHead(bucketName, key) {
  try {
    await preflightSdkAuthorization(objectUrl(bucketName, key))
    const [metadata] = await getBucket(bucketName).file(key).getMetadata()

    return {
      etag: metadata.etag || null,
      generation: metadata.generation || null,
      lastModified: normalizeLastModified(metadata.updated),
    }
  } catch (error) {
    const normalized = normalizeGcsError(error, bucketName, key)
    if (normalized === null) return null
    throw normalized
  }
}

export async function gcsDeleteMany(bucketName, keys = []) {
  const uniqueKeys = Array.from(
    new Set(
      (Array.isArray(keys) ? keys : []).map((key) => String(key || '').trim()).filter(Boolean)
    )
  )
  if (uniqueKeys.length === 0) return { deletedKeys: [], missingKeys: [], failedKeys: [] }
  try {
    await preflightSdkAuthorization(objectUrl(bucketName, uniqueKeys[0]))
  } catch (error) {
    return {
      deletedKeys: [],
      missingKeys: [],
      failedKeys: uniqueKeys.map((key) => ({ key, error })),
    }
  }

  const outcomes = await Promise.all(
    uniqueKeys.map(async (key) => {
      try {
        await getBucket(bucketName).file(key).delete()
        return {
          key,
          status: 'deleted',
        }
      } catch (error) {
        const normalized = normalizeGcsError(error, bucketName, key)
        if (normalized === null) {
          return {
            key,
            status: 'missing',
          }
        }

        return {
          key,
          status: 'error',
          error: normalized,
        }
      }
    })
  )

  return {
    deletedKeys: outcomes
      .filter((outcome) => outcome.status === 'deleted')
      .map((outcome) => outcome.key),
    missingKeys: outcomes
      .filter((outcome) => outcome.status === 'missing')
      .map((outcome) => outcome.key),
    failedKeys: outcomes
      .filter((outcome) => outcome.status === 'error')
      .map((outcome) => ({
        key: outcome.key,
        error: outcome.error,
      })),
  }
}

export async function gcsListPrefix(bucketName, prefix, { cursor, limit = 1000 } = {}) {
  try {
    await preflightSdkAuthorization(objectUrl(bucketName, String(prefix || '').trim()))
    const [files, , apiResponse] = await getBucket(bucketName).getFiles({
      prefix: String(prefix || '').trim(),
      pageToken: cursor || undefined,
      maxResults: limit,
      autoPaginate: false,
    })

    return {
      items: (Array.isArray(files) ? files : []).map((file) => ({
        key: file.name,
        pathname: file.name,
        uploadedAt: normalizeLastModified(file.metadata?.updated)?.toISOString() || null,
        size: normalizeSize(file.metadata?.size),
        sizeBytes: normalizeSize(file.metadata?.size),
        contentType: file.metadata?.contentType || null,
      })),
      cursor: apiResponse?.nextPageToken || null,
    }
  } catch (error) {
    const normalized = normalizeGcsError(error, bucketName, prefix)
    if (normalized === null) {
      return {
        items: [],
        cursor: null,
      }
    }
    throw normalized
  }
}
