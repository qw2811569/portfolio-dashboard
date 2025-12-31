import { createHmac, timingSafeEqual } from 'crypto'
import { createRemoteCorruptError } from './store-read-errors.js'
import { withUpstreamTimeout } from './upstream-timeout.js'
import { isProductionServerRuntime } from './portfolio-policy.js'

export const DEFAULT_SIGNED_BLOB_TTL_MS = 15 * 60 * 1000
export const SIGNED_BLOB_MARKER = 'signed-blob-v1'
export const SIGNED_BLOB_READ_ROUTE = '/api/blob-read'
const DEFAULT_LOCAL_ORIGIN = 'http://127.0.0.1:3002'

function readEnv(name) {
  return String(process.env[name] || '').trim()
}

function normalizeOptionalOrigin(value) {
  const text = String(value || '').trim()
  return text ? text.replace(/\/$/, '') : ''
}

function normalizeOrigin(value) {
  const text = String(value || '').trim()
  return (text || DEFAULT_LOCAL_ORIGIN).replace(/\/$/, '')
}

function resolveLegacyVercelOrigin() {
  const host = readEnv('VERCEL_URL')
  if (!host) return ''
  if (/^https?:\/\//i.test(host)) return normalizeOptionalOrigin(host)
  return normalizeOrigin(`https://${host}`)
}

function safeLoopbackOrigin(req) {
  // SECURITY (SSRF / internal-token exfil): the host is ALWAYS hardcoded loopback and is NEVER derived
  // from the request `Host` / `X-Forwarded-Host` header (attacker-controllable — `Host: attacker.com`
  // would send an internal-token-bearing self-call, or a valid signed-blob URL, to an attacker origin).
  // Only the PORT is taken from the server-controlled listening socket (`req.socket.localPort` = the port
  // the OS accepted this connection on, i.e. our own app port), so an internal self-call still reaches
  // THIS server on the correct port without trusting any client input.
  const port = Number(req?.socket?.localPort) || Number(process.env.PORT) || 3002
  return `http://127.0.0.1:${port}`
}

function normalizeExpiresAt(value) {
  const numeric = Math.trunc(Number(value))
  return numeric > 0 ? numeric : 0
}

export function extractBlobPathname(value) {
  const text = String(value || '').trim()
  if (!text) return ''

  if (/^https?:\/\//i.test(text)) {
    try {
      return decodeURIComponent(new URL(text).pathname).replace(/^\/+/, '')
    } catch {
      return ''
    }
  }

  return text.replace(/^\/+/, '')
}

export function resolveConfiguredAppOrigin() {
  return (
    normalizeOptionalOrigin(readEnv('APP_ORIGIN')) ||
    resolveLegacyVercelOrigin() ||
    DEFAULT_LOCAL_ORIGIN
  )
}

export function resolveSignedBlobOrigin(req) {
  // SECURITY: configured app origin only, else a safe hardcoded-loopback (never the request Host).
  return (
    normalizeOptionalOrigin(readEnv('APP_ORIGIN')) ||
    resolveLegacyVercelOrigin() ||
    safeLoopbackOrigin(req)
  )
}

export function resolveInternalApiOrigin(req) {
  // SECURITY: internal self-calls attach the internal bearer token (buildInternalAuthHeaders), so the
  // origin is NEVER derived from the request Host, and NOT from the generic public APP_ORIGIN either —
  // a token-bearing call should stay on the INTERNAL path. Use the explicit INTERNAL_API_ORIGIN, else the
  // legacy Vercel origin (serverless has no loopback), else a safe hardcoded loopback (VM/self-host).
  // (APP_ORIGIN is intentionally excluded here so the internal token never traverses the public origin;
  // if a deployment only sets APP_ORIGIN, the loopback below still reaches this same server.)
  return (
    normalizeOptionalOrigin(readEnv('INTERNAL_API_ORIGIN')) ||
    resolveLegacyVercelOrigin() ||
    safeLoopbackOrigin(req)
  )
}

export function getSignedBlobSecret() {
  const candidates = [
    process.env.BLOB_SIGNING_SECRET,
    process.env.BLOB_READ_WRITE_TOKEN,
    process.env.PUB_BLOB_TELEMETRY_TOKEN,
    process.env.PUB_BLOB_READ_WRITE_TOKEN,
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean)

  if (candidates.length > 0) return candidates[0]
  // SECURITY (B2a): the VITEST fixed secret is a TEST convenience only and must never be selectable in
  // production — otherwise a production host with no blob token configured would sign/verify blobs with a
  // publicly-known constant. Fail-closed (throw) in production instead.
  if (process.env.VITEST && !isProductionServerRuntime()) return 'vitest-signed-blob-secret'
  throw new Error('signed blob secret not configured')
}

function buildSigningPayload({ pathname, expiresAt, download = false }) {
  return [SIGNED_BLOB_MARKER, pathname, String(expiresAt), download ? '1' : '0'].join(':')
}

export function signBlobRead({ pathname, expiresAt, download = false }) {
  const normalizedPath = extractBlobPathname(pathname)
  const normalizedExpiresAt = normalizeExpiresAt(expiresAt)
  if (!normalizedPath) throw new Error('blob pathname is required for signing')
  if (!normalizedExpiresAt) throw new Error('blob expiresAt is required for signing')

  return createHmac('sha256', getSignedBlobSecret())
    .update(
      buildSigningPayload({
        pathname: normalizedPath,
        expiresAt: normalizedExpiresAt,
        download,
      })
    )
    .digest('hex')
}

export function createSignedBlobReadUrl(
  pathname,
  { origin, ttlMs = DEFAULT_SIGNED_BLOB_TTL_MS, expiresAt, download = false } = {}
) {
  const normalizedPath = extractBlobPathname(pathname)
  if (!normalizedPath) throw new Error('blob pathname is required')

  const resolvedExpiresAt =
    normalizeExpiresAt(expiresAt) ||
    Date.now() + Math.max(1000, Number(ttlMs) || DEFAULT_SIGNED_BLOB_TTL_MS)
  const url = new URL(
    SIGNED_BLOB_READ_ROUTE,
    normalizeOrigin(origin || resolveConfiguredAppOrigin())
  )
  url.searchParams.set('path', normalizedPath)
  url.searchParams.set('expires', String(resolvedExpiresAt))
  url.searchParams.set(
    'sig',
    signBlobRead({
      pathname: normalizedPath,
      expiresAt: resolvedExpiresAt,
      download,
    })
  )
  if (download) url.searchParams.set('download', '1')
  return url.toString()
}

export function verifySignedBlobReadQuery(query = {}) {
  const pathname = extractBlobPathname(query.path || query.pathname)
  const expiresAt = normalizeExpiresAt(query.expires || query.expiresAt)
  const signature = String(query.sig || query.signature || '').trim()
  const download =
    String(query.download || '')
      .trim()
      .toLowerCase() === '1'

  if (!pathname || !expiresAt || !signature) {
    return { ok: false, error: 'missing signed blob params' }
  }

  if (Date.now() > expiresAt) {
    return { ok: false, error: 'signed blob url expired' }
  }

  const expected = signBlobRead({ pathname, expiresAt, download })
  const actualBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  const isValid =
    actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)

  if (!isValid) {
    return { ok: false, error: 'invalid signed blob signature' }
  }

  return { ok: true, pathname, expiresAt, download }
}

async function throwSignedBlobFetchError(response) {
  const detail = await response.text().catch(() => '')
  throw new Error(detail || `signed blob fetch failed (${response.status})`)
}

export async function fetchSignedBlobJson(
  pathname,
  {
    origin,
    ttlMs = DEFAULT_SIGNED_BLOB_TTL_MS,
    expiresAt,
    fetchImpl = fetch,
    headers,
    errorKey,
  } = {}
) {
  if (errorKey != null && (typeof errorKey !== 'string' || /[?#]|:\/\//.test(errorKey))) {
    throw new TypeError('signed blob errorKey must be a logical key')
  }
  const url = createSignedBlobReadUrl(pathname, { origin, ttlMs, expiresAt })
  const response = await fetchImpl(url, withUpstreamTimeout({ headers }))
  if (!response.ok) {
    await throwSignedBlobFetchError(response)
  }
  // Body acquisition is IO even when a stream rejects with a SyntaxError.
  const text = await response.text()
  if (typeof text !== 'string') throw new TypeError('signed blob text must be a string')
  try {
    return JSON.parse(text)
  } catch (cause) {
    throw createRemoteCorruptError(
      'vercel',
      errorKey ?? extractBlobPathname(pathname),
      cause,
      'signed-url'
    )
  }
}
