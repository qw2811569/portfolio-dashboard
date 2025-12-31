// @ts-check
import { isIP } from 'node:net'

/**
 * Pure helpers for dashboard login throttling and action-tier auth checks.
 *
 * The server owns the live token stores; this module only evaluates already
 * identified credentials and keeps the in-memory attempt windows created by
 * the caller. Restarting the process intentionally resets login throttles.
 */

export const SHIP_CONFIRMATION = 'I-ACK-TERMINAL'

export const DEFAULT_LOGIN_RATE_LIMIT = Object.freeze({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 5 * 60 * 1000,
  retryAfterSeconds: 5 * 60,
})

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function positiveInteger(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function firstHeaderValue(value) {
  if (Array.isArray(value)) return String(value[0] || '').trim()
  return String(value || '').trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function firstForwardedFor(value) {
  return firstHeaderValue(value).split(',').map((part) => part.trim()).find(Boolean) || ''
}

function normalizedIp(value) {
  const candidate = firstHeaderValue(value).split(',')[0].trim()
  return isIP(candidate) ? candidate : ''
}

function isLoopbackIp(value) {
  const candidate = normalizedIp(value)
  return candidate === '::1'
    || /^127\./.test(candidate)
    || /^::ffff:127\./i.test(candidate)
}

/**
 * @param {object} opts
 * @param {unknown} opts.remoteAddress
 * @param {unknown} [opts.realIp]
 * @param {unknown} opts.forwardedFor
 */
export function getLoginAttemptIdentity({ remoteAddress, realIp, forwardedFor }) {
  const remote = normalizedIp(remoteAddress) || String(remoteAddress || '').trim() || 'unknown'
  const forwarded = firstForwardedFor(forwardedFor)
  // The bridge binds to loopback in production. Only when the immediate socket peer is that trusted
  // reverse proxy may we use X-Real-IP, which tracked nginx overwrites with $remote_addr. XFF is retained
  // for diagnostics only: $proxy_add_x_forwarded_for preserves caller input and therefore cannot key a
  // security control.
  const trustedRealIp = isLoopbackIp(remote) ? normalizedIp(realIp) : ''
  const clientIp = trustedRealIp || remote
  return {
    key: clientIp,
    ip: clientIp,
    remoteAddress: remote,
    forwardedFor: forwarded,
    realIp: trustedRealIp,
    trustedProxy: Boolean(trustedRealIp),
  }
}

/**
 * @param {object} [opts]
 * @param {number} [opts.maxAttempts]
 * @param {number} [opts.windowMs]
 * @param {number} [opts.lockoutMs]
 * @param {number} [opts.retryAfterSeconds]
 */
export function createLoginRateLimiter(opts = {}) {
  const lockoutMs = positiveInteger(opts.lockoutMs, DEFAULT_LOGIN_RATE_LIMIT.lockoutMs)
  const config = {
    maxAttempts: positiveInteger(opts.maxAttempts, DEFAULT_LOGIN_RATE_LIMIT.maxAttempts),
    windowMs: positiveInteger(opts.windowMs, DEFAULT_LOGIN_RATE_LIMIT.windowMs),
    lockoutMs,
    retryAfterSeconds: positiveInteger(opts.retryAfterSeconds, Math.ceil(lockoutMs / 1000)),
  }
  /** @type {Map<string, { attempts: number[], lockedUntil: number }>} */
  const attemptsByKey = new Map()

  /**
   * @param {string} key
   * @param {number} now
   */
  function readActiveEntry(key, now) {
    const entry = attemptsByKey.get(key)
    if (!entry) return { attempts: [], lockedUntil: 0 }
    if (entry.lockedUntil && entry.lockedUntil <= now) {
      attemptsByKey.delete(key)
      return { attempts: [], lockedUntil: 0 }
    }
    const attempts = entry.attempts.filter((attemptedAt) => now - attemptedAt <= config.windowMs)
    if (!attempts.length && !entry.lockedUntil) attemptsByKey.delete(key)
    else attemptsByKey.set(key, { attempts, lockedUntil: entry.lockedUntil || 0 })
    return { attempts, lockedUntil: entry.lockedUntil || 0 }
  }

  /**
   * @param {string} key
   * @param {number} now
   */
  function isLocked(key, now) {
    const entry = readActiveEntry(key, now)
    if (entry.lockedUntil > now) {
      return {
        ok: false,
        code: 'rate_limited',
        retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
        lockedUntil: entry.lockedUntil,
        attempts: entry.attempts.length,
      }
    }
    return {
      ok: true,
      attempts: entry.attempts.length,
      remaining: Math.max(0, config.maxAttempts - entry.attempts.length),
    }
  }

  return {
    config,
    /**
     * @param {string} key
     * @param {number} [now]
     */
    isLocked(key, now = Date.now()) {
      return isLocked(key, now)
    },
    /**
     * @param {string} key
     * @param {number} [now]
     */
    recordFailure(key, now = Date.now()) {
      const locked = isLocked(key, now)
      if (!locked.ok) return locked
      const entry = readActiveEntry(key, now)
      const attempts = [...entry.attempts, now]
      if (attempts.length > config.maxAttempts) {
        const lockedUntil = now + config.lockoutMs
        attemptsByKey.set(key, { attempts, lockedUntil })
        return {
          ok: false,
          code: 'rate_limited',
          retryAfterSeconds: Math.max(1, Math.ceil(config.lockoutMs / 1000)),
          lockedUntil,
          attempts: attempts.length,
        }
      }
      attemptsByKey.set(key, { attempts, lockedUntil: 0 })
      return {
        ok: true,
        attempts: attempts.length,
        remaining: Math.max(0, config.maxAttempts - attempts.length),
      }
    },
    /**
     * @param {string} key
     */
    reset(key) {
      attemptsByKey.delete(key)
    },
    clear() {
      attemptsByKey.clear()
    },
  }
}

/**
 * @param {unknown} kind
 * @param {object} opts
 * @param {boolean} opts.allowDisabledBridge
 */
function hasBridgeCredential(kind, { allowDisabledBridge }) {
  if (!kind) return false
  if (kind === 'disabled') return allowDisabledBridge
  return true
}

/**
 * @param {object} opts
 * @param {'observe'|'mutate'|'ship'} opts.tier
 * @param {unknown} [opts.dashboardTokenKind]
 * @param {unknown} [opts.bridgeTokenKind]
 * @param {unknown} [opts.confirm]
 * @param {boolean} [opts.dashboardRequired]
 * @param {boolean} [opts.allowDisabledBridge]
 */
export function evaluateActionTier({
  tier,
  dashboardTokenKind,
  bridgeTokenKind,
  confirm,
  dashboardRequired = true,
  allowDisabledBridge = false,
}) {
  if (tier === 'observe') return { ok: true, tier }

  if (dashboardRequired && dashboardTokenKind !== 'dashboard') {
    return {
      ok: false,
      tier,
      status: 401,
      code: 'dashboard_auth_required',
      error: 'dashboard cookie required',
    }
  }

  if (!hasBridgeCredential(bridgeTokenKind, { allowDisabledBridge })) {
    return {
      ok: false,
      tier,
      status: 403,
      code: 'bearer_auth_required',
      error: 'bridge bearer token required',
    }
  }

  if (tier === 'ship' && confirm !== SHIP_CONFIRMATION) {
    return {
      ok: false,
      tier,
      status: 428,
      code: 'ship_confirmation_required',
      error: 'ship confirmation required',
      requiredConfirm: SHIP_CONFIRMATION,
    }
  }

  return { ok: true, tier }
}
