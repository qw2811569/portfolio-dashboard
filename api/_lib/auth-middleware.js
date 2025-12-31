import { timingSafeEqual } from 'node:crypto'
import { loadLocalEnvIfPresent } from './local-env.js'
import {
  getAuthClaimFromRequest,
  isProductionServerRuntime,
  normalizeAuthClaim,
} from './portfolio-policy.js'

function getHeader(req, name) {
  const headers = req?.headers || {}
  const expected = String(name || '').toLowerCase()

  if (typeof headers.get === 'function') {
    return headers.get(expected) || headers.get(name) || ''
  }

  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() !== expected) continue
    return Array.isArray(value) ? value[0] : value
  }

  return ''
}

function getRequestHost(req) {
  return String(getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || '')
    .split(',')[0]
    .trim()
}

function isLocalHost(host = '') {
  return (
    /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host) || /^192\.168\.\d+\.\d+(?::\d+)?$/i.test(host)
  )
}

function getBearerToken(req) {
  const raw = String(getHeader(req, 'authorization') || '').trim()
  if (!raw.toLowerCase().startsWith('bearer ')) return ''
  return raw.slice(7).trim()
}

export function getInternalApiAuthToken() {
  loadLocalEnvIfPresent()
  return String(process.env.BRIDGE_INTERNAL_TOKEN || process.env.BRIDGE_AUTH_TOKEN || '').trim()
}

export function buildInternalAuthHeaders(headers = {}) {
  const token = getInternalApiAuthToken()
  return token ? { ...headers, Authorization: `Bearer ${token}` } : headers
}

function getAcceptedInternalTokens({ includeCronSecret = true } = {}) {
  loadLocalEnvIfPresent()
  // Accept the bridge token AND the cron secret for INBOUND validation: systemd cron units send
  // `Authorization: Bearer $CRON_SECRET`, and now that the production localhost bypass is closed (SWEEP-39)
  // on-box cron must authenticate by token. CRON_SECRET is an on-box-only secret (same trust level as the
  // bridge token), so accepting it does not widen external exposure and avoids a VM secret-rotation to
  // deploy this fix. (Outbound self-calls still use getInternalApiAuthToken() = the bridge token.)
  const candidates = [process.env.BRIDGE_INTERNAL_TOKEN, process.env.BRIDGE_AUTH_TOKEN]
  if (includeCronSecret) candidates.push(process.env.CRON_SECRET)
  return candidates.map((value) => String(value || '').trim()).filter(Boolean)
}

// Constant-time equality for a single (accepted token, presented token) pair. The length pre-check keeps
// timingSafeEqual from throwing RangeError on unequal-length buffers; the byte comparison itself is
// timing-safe, so an attacker cannot recover the secret one character at a time.
function timingSafeTokenEqual(token, presented) {
  const tokenBuffer = Buffer.from(token)
  const presentedBuffer = Buffer.from(presented)
  return (
    tokenBuffer.length === presentedBuffer.length && timingSafeEqual(tokenBuffer, presentedBuffer)
  )
}

// Exported for testability (B2a #15): folds every accepted token WITHOUT early-returning on the first
// match, so the number of comparisons — and thus the timing — does not leak which/how many secrets exist.
// `compare` is injectable so a test can assert the no-early-return property directly (the real callers
// always use the timing-safe default).
export function matchesAnyAcceptedToken(presented, tokens, compare = timingSafeTokenEqual) {
  let matched = false
  for (const token of tokens) {
    const isMatch = compare(token, presented)
    matched = isMatch || matched
  }
  return matched
}

export function hasValidInternalToken(req) {
  const presented = getBearerToken(req)
  if (!presented) return false
  return matchesAnyAcceptedToken(presented, getAcceptedInternalTokens())
}

export function hasValidOperatorToken(req) {
  const presented = getBearerToken(req)
  if (!presented) return false
  return matchesAnyAcceptedToken(presented, getAcceptedInternalTokens({ includeCronSecret: false }))
}

function hasValidSignedAuthClaim(req) {
  return Boolean(normalizeAuthClaim(getAuthClaimFromRequest(req)))
}

export function isLocalRequest(req) {
  // SECURITY (SWEEP-39): the localhost bypass is a LOCAL-DEV convenience only and must NEVER fire in
  // production. A production VM sits behind nginx, which proxies every request from 127.0.0.1 carrying a
  // client-controlled Host / X-Forwarded-Host — so a header-based "is this localhost?" check is trivially
  // spoofable by any internet caller (`curl https://<vm>/api/... -H 'Host: localhost'`). In production,
  // on-box callers (systemd cron) authenticate with the internal bearer token (CRON_SECRET / bridge token)
  // instead of this bypass. Production detection is fail-closed and shared with the auth-claim gate
  // (isProductionServerRuntime keys off NODE_ENV too, so the VM — NODE_ENV=production, APP_ENV unset — is
  // correctly treated as production, and a stray APP_ENV=development cannot downgrade it).
  if (isProductionServerRuntime()) return false
  const host = getRequestHost(req)
  if (host) return isLocalHost(host)
  return Boolean(process.env.VITEST)
}

export function isAuthorizedApiRequest(req, { allowAnonymous = false } = {}) {
  if (allowAnonymous) return true
  if (process.env.VITEST && !isProductionServerRuntime()) return true
  if (hasValidInternalToken(req)) return true
  if (hasValidSignedAuthClaim(req)) return true
  if (isLocalRequest(req)) return true
  return false
}

function maybeSetCorsHeaders(req, res, { allowCrossOrigin = false } = {}) {
  if (!allowCrossOrigin) return
  const origin = String(getHeader(req, 'origin') || '').trim()
  if (!origin) return
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
}

export function withApiAuth(handler, options = {}) {
  return async function guardedHandler(req, res) {
    loadLocalEnvIfPresent()
    maybeSetCorsHeaders(req, res, options)

    if (req?.method === 'OPTIONS') {
      if (options.allowCrossOrigin) return res.status(200).end()
      return res.status(405).json({ error: 'Method not allowed' })
    }

    if (!isAuthorizedApiRequest(req, options)) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    return handler(req, res)
  }
}

/**
 * Guard an operational endpoint with the shared internal-token boundary.
 *
 * Anonymous callers receive 401. Signed dashboard principals and cron-only
 * machine credentials are authenticated-but-not-operator (403). Bridge internal
 * bearer tokens are the operator credential; portfolio ownership and dashboard
 * roles are intentionally not used for host diagnostics. The test/local bypass
 * never participates in this stricter boundary.
 */
export function withOperatorApiAuth(handler, options = {}) {
  return async function operatorGuardedHandler(req, res) {
    loadLocalEnvIfPresent()
    maybeSetCorsHeaders(req, res, options)

    if (req?.method === 'OPTIONS') {
      if (options.allowCrossOrigin) return res.status(200).end()
      return res.status(405).json({ error: 'Method not allowed' })
    }

    if (hasValidOperatorToken(req)) return handler(req, res)

    // A valid dashboard claim or cron-only internal token is authenticated,
    // but neither grants infrastructure-operator authority.
    if (hasValidSignedAuthClaim(req) || hasValidInternalToken(req)) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    return res.status(401).json({ error: 'Unauthorized' })
  }
}
