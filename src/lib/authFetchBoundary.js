// @ts-check

import { retryBootstrapAuthSession } from './authSession.js'

export const AUTH_SESSION_BLOCKED_EVENT = 'pf:auth-session-blocked'

const BOUNDARY_STATE_KEY = Symbol.for('pf.authFetchBoundary.state')
const DEFAULT_THROTTLE_MS = 2_000
const BOOTSTRAP_PATH = '/api/session/bootstrap'

/** @param {unknown} input */
function getRequestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  if (input && typeof input === 'object' && 'url' in input) {
    return String(input.url || '')
  }
  return ''
}

/** @param {unknown} input @param {RequestInit | undefined} init */
function getRequestMethod(input, init) {
  if (init?.method) return String(init.method).toUpperCase()
  if (input && typeof input === 'object' && 'method' in input) {
    return String(input.method || 'GET').toUpperCase()
  }
  return 'GET'
}

/** @param {string} rawUrl @param {string} origin */
function getSameOriginApiPath(rawUrl, origin) {
  if (!rawUrl) return ''
  try {
    const parsed = new URL(rawUrl, origin || 'http://localhost')
    if (origin && parsed.origin !== origin) return ''
    return parsed.pathname.startsWith('/api/') ? parsed.pathname : ''
  } catch {
    return rawUrl.startsWith('/api/') ? rawUrl.split(/[?#]/, 1)[0] : ''
  }
}

/** @param {unknown} response */
function hasBasicChallenge(response) {
  if (!response || typeof response !== 'object' || !('headers' in response)) return false
  const headers = response.headers
  if (!headers || typeof headers !== 'object' || !('get' in headers)) return false
  return Boolean(String(headers.get('www-authenticate') || '').trim())
}

/**
 * @param {EventTarget | null} eventTarget
 * @param {Record<string, unknown>} detail
 */
function dispatchBlockedEvent(eventTarget, detail) {
  if (!eventTarget) return
  eventTarget.dispatchEvent(new CustomEvent(AUTH_SESSION_BLOCKED_EVENT, { detail }))
}

/**
 * Install the single response-level auth choke point. It observes 401s but never
 * resends the original request, so POST/PUT/PATCH/DELETE remain at-most-once here.
 *
 * @param {{
 *   target?: typeof globalThis | Record<string | symbol, any>,
 *   eventTarget?: EventTarget | null,
 *   bootstrap?: typeof retryBootstrapAuthSession,
 *   reload?: () => void,
 *   now?: () => number,
 *   throttleMs?: number,
 * }} options
 */
export function installAuthFetchBoundary({
  target = globalThis,
  eventTarget = typeof window === 'undefined' ? null : window,
  bootstrap = retryBootstrapAuthSession,
  reload = () => globalThis.location?.reload(),
  now = Date.now,
  throttleMs = DEFAULT_THROTTLE_MS,
} = {}) {
  const existing = target[BOUNDARY_STATE_KEY]
  if (existing?.patchedFetch && target.fetch === existing.patchedFetch) return existing.controls

  const originalFetch = target.fetch
  if (typeof originalFetch !== 'function') {
    return { installed: false, uninstall: () => {} }
  }

  let recoveryPromise = null
  let lastHandledAt = null

  /** @param {Record<string, unknown>} detail */
  const notifyBlocked = (detail) => {
    const currentTime = now()
    if (lastHandledAt != null && currentTime - lastHandledAt < throttleMs) return
    lastHandledAt = currentTime
    dispatchBlockedEvent(eventTarget, detail)
  }

  /** @param {{url: string, method: string}} request */
  const recoverClaimSession = (request) => {
    if (recoveryPromise) return recoveryPromise

    const currentTime = now()
    if (lastHandledAt != null && currentTime - lastHandledAt < throttleMs) {
      return Promise.resolve(null)
    }
    lastHandledAt = currentTime

    const activeRecovery = Promise.resolve()
      .then(() => bootstrap())
      .then((result) => {
        if (result?.status === 'ready') {
          reload()
          return result
        }

        dispatchBlockedEvent(eventTarget, {
          status: result?.status || 'retryable-error',
          reason: result?.reason || 'bootstrap_failed',
          ...request,
        })
        return result
      })
      .catch(() => {
        dispatchBlockedEvent(eventTarget, {
          status: 'retryable-error',
          reason: 'bootstrap_failed',
          ...request,
        })
        return null
      })
      .finally(() => {
        if (recoveryPromise === activeRecovery) recoveryPromise = null
      })

    recoveryPromise = activeRecovery
    return activeRecovery
  }

  const patchedFetch = async function authBoundaryFetch(input, init) {
    const response = await originalFetch.call(this, input, init)
    if (Number(response?.status) !== 401) return response

    const url = getRequestUrl(input)
    const origin = String(target.location?.origin || '')
    const apiPath = getSameOriginApiPath(url, origin)
    if (!apiPath || apiPath === BOOTSTRAP_PATH) return response

    const request = { url, method: getRequestMethod(input, init) }
    if (hasBasicChallenge(response)) {
      notifyBlocked({
        status: 'auth-required',
        reason: 'basic_auth_required',
        ...request,
      })
    } else {
      void recoverClaimSession(request)
    }

    return response
  }

  const controls = {
    installed: true,
    uninstall() {
      if (target.fetch === patchedFetch) target.fetch = originalFetch
      if (target[BOUNDARY_STATE_KEY]?.patchedFetch === patchedFetch) {
        delete target[BOUNDARY_STATE_KEY]
      }
    },
  }

  target.fetch = patchedFetch
  target[BOUNDARY_STATE_KEY] = { originalFetch, patchedFetch, controls }
  return controls
}

export function __resetAuthFetchBoundaryForTests(target = globalThis) {
  const state = target[BOUNDARY_STATE_KEY]
  if (state?.patchedFetch && target.fetch === state.patchedFetch) {
    target.fetch = state.originalFetch
  }
  delete target[BOUNDARY_STATE_KEY]
}
