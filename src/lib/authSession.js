import { toNullableNumber } from './numericUtils.js'

const AUTH_COOKIE_NAMES = ['pf_auth_claim', 'portfolio_auth_claim', 'portfolio_claim']
const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 10_000
let bootstrapRetryPromise = null
let bootstrapSessionReady = false

function parseCookieString(value = '') {
  return Object.fromEntries(
    String(value || '')
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separatorIndex = entry.indexOf('=')
        if (separatorIndex <= 0) return [entry, '']
        return [entry.slice(0, separatorIndex).trim(), entry.slice(separatorIndex + 1).trim()]
      })
  )
}

function decodeBase64UrlJson(value = '') {
  try {
    const base64 = String(value || '')
      .replace(/-/g, '+')
      .replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    return JSON.parse(atob(padded))
  } catch {
    return null
  }
}

function decodeReadableAuthPayload(token = '') {
  const decoded = (() => {
    try {
      return decodeURIComponent(String(token || '').trim())
    } catch {
      return String(token || '').trim()
    }
  })()
  const parts = decoded.split('.')
  if (parts.length === 3) return decodeBase64UrlJson(parts[1])

  try {
    return JSON.parse(decoded)
  } catch {
    return null
  }
}

export function getReadableAuthSessionState({
  cookieString = typeof document === 'undefined' ? '' : document.cookie,
  nowMs = Date.now(),
} = {}) {
  const cookies = parseCookieString(cookieString)
  const token = AUTH_COOKIE_NAMES.map((name) => cookies[name]).find(Boolean)
  if (!token) return { available: false, reason: 'missing' }

  const payload = decodeReadableAuthPayload(token)
  if (!payload) return { available: true, reason: 'opaque' }

  // Choice (b): a readable legacy claim is only a client hint after the canonical bootstrap POST.
  // If its payload is malformed, downgrade it to opaque and let bootstrap readiness decide whether
  // the mounted app may proceed. We deliberately do NOT choose (a) cookie deletion here: deletion is
  // path/domain-sensitive, cannot clear the HttpOnly canonical claim, and would turn this render-time
  // reader into a side effect. A finite readable `exp` remains useful diagnostics for valid/expired
  // aliases, but malformed legacy bytes must never become a second auth authority after bootstrap.
  const exp = toNullableNumber(payload.exp)
  if (exp == null) return { available: true, reason: 'opaque' }
  if (exp * 1000 <= nowMs) {
    return { available: false, reason: 'expired', exp }
  }

  return { available: true, reason: 'valid', exp }
}

export function isReadableAuthSessionAvailable(options) {
  // The app mounts only after bootstrap succeeds. Once that server-owned boundary is ready, an
  // expired or malformed readable alias may be stale but cannot veto the valid HttpOnly session.
  if (bootstrapSessionReady) return true
  return getReadableAuthSessionState(options).available
}

export async function bootstrapAuthSession({
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  endpoint = '/api/session/bootstrap',
  timeoutMs = DEFAULT_BOOTSTRAP_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return {
      status: 'retryable-error',
      reason: 'fetch_unavailable',
      httpStatus: 0,
    }
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      credentials: 'include',
      signal: controller?.signal,
    })
    const httpStatus = Number.isFinite(response?.status) ? response.status : 0
    if (response?.ok) {
      bootstrapSessionReady = true
      return {
        status: 'ready',
        reason: 'bootstrap_succeeded',
        httpStatus,
      }
    }

    if (httpStatus === 401) {
      bootstrapSessionReady = false
      const authenticate = String(response?.headers?.get?.('www-authenticate') || '').trim()
      return {
        status: 'auth-required',
        reason: authenticate ? 'basic_auth_required' : 'session_unauthorized',
        httpStatus,
      }
    }

    return {
      status: 'retryable-error',
      reason: httpStatus >= 500 ? 'server_error' : 'unexpected_response',
      httpStatus,
    }
  } catch (error) {
    return {
      status: 'retryable-error',
      reason: error?.name === 'AbortError' ? 'timeout' : 'request_failed',
      httpStatus: 0,
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function retryBootstrapAuthSession(options = {}) {
  if (bootstrapRetryPromise) return bootstrapRetryPromise

  const retryPromise = bootstrapAuthSession(options).finally(() => {
    if (bootstrapRetryPromise === retryPromise) bootstrapRetryPromise = null
  })
  bootstrapRetryPromise = retryPromise
  return retryPromise
}

export function __resetAuthSessionForTests() {
  bootstrapRetryPromise = null
  bootstrapSessionReady = false
}
