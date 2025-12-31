// @ts-check

import crypto from 'node:crypto'
import {
  AUTH_PROFILE,
  AUTH_TOKEN,
  AUTH_TOKEN_PREVIEW,
  DASHBOARD_COOKIE_NAME,
  DASHBOARD_PIN,
  DASHBOARD_TOKEN_TTL_MS,
  INTERNAL_TOKEN,
  VALID_TOKENS,
} from './config.mjs'
import { bridgeAuthLimiter, dashboardLoginLimiter, dashboardTokens } from './state.mjs'
import {
  evaluateActionTier,
  getLoginAttemptIdentity,
} from '../lib/auth-tiers.mjs'
import { log } from './logging.mjs'

export { bridgeAuthLimiter, dashboardLoginLimiter, getLoginAttemptIdentity }

export const PUBLIC_HTTP_ROUTES = new Set([
  '/',
  '/index.html',
  '/dashboard',
  '/dashboard/',
  '/dashboard/index.html',
  '/login.html',
  '/dashboard/login.html',
  '/dashboard/login',
  '/api/health',
  '/api/pm2-stats',
])

export const DASHBOARD_HTTP_ROUTES = [
  /^\/api\/dashboard-snapshot$/,
  /^\/api\/ops-snapshot$/,
  /^\/api\/silent-drop-mute$/,
  /^\/api\/pending-decisions$/,
  /^\/api\/pending-decisions\/[^/]+\/answer$/,
  /^\/api\/project$/,
  /^\/api\/retention-status$/,
  /^\/api\/status$/,
  /^\/api\/sessions$/,
  /^\/api\/tasks$/,
  /^\/api\/workers\/dispatch$/,
  /^\/api\/workers\/dispatch\/[^/]+$/,
  /^\/api\/send$/,
  /^\/api\/terminal\/create$/,
  /^\/api\/tasks\/sync$/,
  /^\/api\/tasks\/[^/]+$/,
  /^\/api\/tasks\/[^/]+\/dispatch$/,
  /^\/api\/tasks\/[^/]+\/complete$/,
  /^\/api\/tasks\/[^/]+\/consensus$/,
  /^\/wake$/,
  /^\/wake\/log\/[^/]+$/,
]

export const PROTECTED_HTTP_ROUTES = [
  /^\/internal\/analyst-reports$/,
  /^\/internal\/analyst-reports\/[^/]+$/,
  /^\/api\/dashboard-snapshot$/,
  /^\/api\/ops-snapshot$/,
  /^\/api\/silent-drop-mute$/,
  /^\/api\/pending-decisions$/,
  /^\/api\/pending-decisions\/[^/]+\/answer$/,
  /^\/api\/project$/,
  /^\/api\/retention-status$/,
  /^\/api\/sessions$/,
  /^\/api\/send$/,
  /^\/api\/terminal\/create$/,
  /^\/api\/tasks$/,
  /^\/api\/tasks\/sync$/,
  /^\/api\/local-status$/,
  /^\/api\/tasks\/[^/]+$/,
  /^\/api\/tasks\/[^/]+\/dispatch$/,
  /^\/api\/tasks\/[^/]+\/complete$/,
  /^\/api\/tasks\/[^/]+\/consensus$/,
  /^\/api\/workers\/dispatch$/,
  /^\/api\/workers\/dispatch\/[^/]+$/,
  /^\/wake$/,
  /^\/wake\/log\/[^/]+$/,
]

export const PROTECTED_WS_MESSAGE_TYPES = new Set([
  'send',
  'session:history',
  'terminal:create',
  'task:list',
  'task:create',
  'task:update',
  'task:dispatch',
  'task:complete',
  'task:consensus',
  'task:sync',
  'worker:dispatch',
])

export const MUTATE_WS_MESSAGE_TYPES = new Set([
  'task:create',
  'task:update',
  'task:dispatch',
  'task:complete',
  'task:consensus',
  'task:sync',
  'worker:dispatch',
])

export const SHIP_WS_MESSAGE_TYPES = new Set([
  'send',
  'terminal:create',
])

export const PRIVATE_WS_OUTBOUND_TYPES = new Set([
  'snapshot',
  'session:open',
  'session:update',
  'session:close',
  'session:history',
  'terminal:data',
  'tasks:snapshot',
  'task:created',
  'task:updated',
  'task:completed',
  'task:dispatched',
  'task:consensus',
  'worker:dispatches',
  'worker:dispatched',
  'worker:completed',
  'worker:log',
])

export function getBearerToken(value) {
  return typeof value === 'string'
    ? value.replace(/^Bearer\s+/i, '')
    : ''
}

export function identifyTokenKind(token) {
  if (!VALID_TOKENS.size) return AUTH_PROFILE === 'development' ? 'disabled' : null
  if (token && AUTH_TOKEN && token === AUTH_TOKEN) return 'prod'
  if (token && AUTH_TOKEN_PREVIEW && token === AUTH_TOKEN_PREVIEW) return 'preview'
  if (token && INTERNAL_TOKEN && token === INTERNAL_TOKEN) return 'internal'
  return null
}

export function pruneDashboardTokens(now = Date.now()) {
  for (const [token, entry] of dashboardTokens.entries()) {
    if (!entry?.expiresAt || entry.expiresAt <= now) dashboardTokens.delete(token)
  }
}

export function issueDashboardToken() {
  pruneDashboardTokens()
  const issuedAt = Date.now()
  const expiresAt = issuedAt + DASHBOARD_TOKEN_TTL_MS
  const token = crypto.randomBytes(32).toString('hex')
  dashboardTokens.set(token, { issuedAt, expiresAt })
  return { token, issuedAt, expiresAt }
}

export function identifyDashboardToken(token) {
  if (!DASHBOARD_PIN || !token) return null
  pruneDashboardTokens()
  return dashboardTokens.has(token) ? 'dashboard' : null
}

export function extractDashboardTokenFromUrl(urlValue) {
  try {
    const url = new URL(urlValue ?? '/', 'http://127.0.0.1')
    return String(url.searchParams.get('dashboard_token') || url.searchParams.get('dashboardToken') || '').trim()
  } catch {
    return ''
  }
}

export function getCookieValue(cookieHeader, name) {
  const source = String(cookieHeader || '')
  if (!source) return ''
  const parts = source.split(';')
  for (const part of parts) {
    const [rawKey, ...rest] = part.trim().split('=')
    if (rawKey !== name) continue
    return decodeURIComponent(rest.join('=').trim())
  }
  return ''
}

export function hasDashboardAuth(req) {
  return identifyDashboardToken(getBearerToken(req.headers.authorization || ''))
    || identifyDashboardToken(getCookieValue(req.headers.cookie, DASHBOARD_COOKIE_NAME))
    || identifyDashboardToken(extractDashboardTokenFromUrl(req.url))
}

export function hasDashboardCookieAuth(req) {
  return identifyDashboardToken(getCookieValue(req.headers.cookie, DASHBOARD_COOKIE_NAME))
}

export function isSecureRequest(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
  if (forwardedProto) return forwardedProto === 'https'
  return Boolean(req.socket?.encrypted)
}

export function buildDashboardCookie(token, req) {
  const parts = [
    `${DASHBOARD_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${Math.floor(DASHBOARD_TOKEN_TTL_MS / 1000)}`,
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (isSecureRequest(req)) parts.push('Secure')
  return parts.join('; ')
}

export function writeDashboardLoginRateLimit(res, limit) {
  res.writeHead(429, {
    'Content-Type': 'application/json',
    'Retry-After': String(limit?.retryAfterSeconds || dashboardLoginLimiter.config.retryAfterSeconds),
  })
  res.end(JSON.stringify({
    ok: false,
    error: 'too_many_login_attempts',
    retryAfterSeconds: limit?.retryAfterSeconds || dashboardLoginLimiter.config.retryAfterSeconds,
  }))
}

export function getRequestAuthIdentity(req) {
  return getLoginAttemptIdentity({
    remoteAddress: req?.socket?.remoteAddress || req?.connection?.remoteAddress || 'unknown',
    realIp: req?.headers?.['x-real-ip'],
    forwardedFor: req?.headers?.['x-forwarded-for'],
  })
}

export function recordBridgeAuthFailure(req) {
  const identity = getRequestAuthIdentity(req)
  return {
    ...bridgeAuthLimiter.recordFailure(identity.key),
    identity,
  }
}

export function resetBridgeAuthFailures(req) {
  const identity = getRequestAuthIdentity(req)
  bridgeAuthLimiter.reset(identity.key)
  return identity
}

export function writeBridgeAuthRateLimit(res, limit, { tier } = {}) {
  const retryAfterSeconds = limit?.retryAfterSeconds || bridgeAuthLimiter.config.retryAfterSeconds
  const payload = {
    ok: false,
    error: 'too many failed authentication attempts',
    code: 'rate_limited',
    retryAfterSeconds,
  }
  if (tier) payload.tier = tier
  res.writeHead(429, {
    'Content-Type': 'application/json',
    'Retry-After': String(retryAfterSeconds),
  })
  res.end(JSON.stringify(payload))
}

export function logDashboardLoginFailure(req, identity, reason, limit) {
  const ua = String(req.headers['user-agent'] || '').replace(/\s+/g, ' ').slice(0, 200)
  const forwarded = identity.forwardedFor ? ` xff=${identity.forwardedFor}` : ''
  const attempts = Number.isFinite(Number(limit?.attempts)) ? ` attempts=${limit.attempts}` : ''
  log(`Dashboard login failed reason=${reason} ip=${identity.ip} remote=${identity.remoteAddress}${forwarded} ua=${JSON.stringify(ua)}${attempts}`)
}

export function hasValidAuth(req) {
  return identifyTokenKind(getBearerToken(req.headers.authorization || ''))
    || identifyTokenKind(getBearerToken(req.headers['x-bridge-token'] || ''))
}

export function requireTier(req, res, tier, body) {
  const bridgeTokenKind = hasValidAuth(req)
  const verdict = evaluateActionTier({
    tier,
    dashboardTokenKind: hasDashboardCookieAuth(req),
    bridgeTokenKind,
    confirm: body?.confirm,
    dashboardRequired: Boolean(DASHBOARD_PIN),
    allowDisabledBridge: AUTH_PROFILE === 'development',
  })
  if (verdict.ok) {
    if (bridgeTokenKind && bridgeTokenKind !== 'disabled') resetBridgeAuthFailures(req)
    return true
  }

  if (verdict.code === 'bearer_auth_required') {
    const failure = recordBridgeAuthFailure(req)
    if (!failure.ok) {
      writeBridgeAuthRateLimit(res, failure, { tier })
      return false
    }
  }

  const payload = {
    ok: false,
    error: verdict.error,
    code: verdict.code,
    tier,
  }
  if (verdict.requiredConfirm) payload.requiredConfirm = verdict.requiredConfirm
  res.writeHead(verdict.status || 403, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
  return false
}

export function isProtectedHttpRoute(pathname, method) {
  if (method === 'OPTIONS') return false
  if ((method === 'GET' || method === 'HEAD') && PUBLIC_HTTP_ROUTES.has(pathname)) return false
  return PROTECTED_HTTP_ROUTES.some((re) => re.test(pathname))
}

export function isDashboardProtectedHttpRoute(pathname, method) {
  if (!DASHBOARD_PIN || method === 'OPTIONS') return false
  return DASHBOARD_HTTP_ROUTES.some((re) => re.test(pathname))
}

export function getWsAuthKinds(req, msg) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const dashboardQueryToken = String(url.searchParams.get('dashboard_token') || url.searchParams.get('dashboardToken') || '').trim()
  const queryToken = url.searchParams.get('token') || ''
  const headerToken = getBearerToken(req.headers.authorization || '')
  const messageToken = typeof msg?.authToken === 'string' ? msg.authToken : ''
  const dashboardMessageToken = typeof msg?.dashboardToken === 'string' ? msg.dashboardToken : ''
  const dashboardTokenKind = identifyDashboardToken(dashboardQueryToken)
    || identifyDashboardToken(headerToken)
    || identifyDashboardToken(dashboardMessageToken)
  const bridgeTokenKind = identifyTokenKind(queryToken)
    || identifyTokenKind(headerToken)
    || identifyTokenKind(messageToken)
  return { dashboardTokenKind, bridgeTokenKind }
}

export function hasWsAuth(req, msg) {
  const { dashboardTokenKind, bridgeTokenKind } = getWsAuthKinds(req, msg)
  if (dashboardTokenKind) return dashboardTokenKind
  if (DASHBOARD_PIN) return bridgeTokenKind && bridgeTokenKind !== 'disabled' ? bridgeTokenKind : null
  return bridgeTokenKind
}

export function wsMessageTier(type) {
  if (SHIP_WS_MESSAGE_TYPES.has(type)) return 'ship'
  if (MUTATE_WS_MESSAGE_TYPES.has(type)) return 'mutate'
  return 'observe'
}

export function requireWsTier(ws, req, msg, tier) {
  const { bridgeTokenKind } = getWsAuthKinds(req, msg)
  const confirm = msg?.confirm ?? msg?.dispatch?.confirm ?? msg?.task?.confirm
  const verdict = evaluateActionTier({
    tier,
    dashboardTokenKind: hasDashboardCookieAuth(req),
    bridgeTokenKind,
    confirm,
    dashboardRequired: Boolean(DASHBOARD_PIN),
    allowDisabledBridge: AUTH_PROFILE === 'development',
  })
  if (verdict.ok) {
    if (bridgeTokenKind && bridgeTokenKind !== 'disabled') resetBridgeAuthFailures(req)
    return true
  }

  if (verdict.code === 'bearer_auth_required') {
    const failure = recordBridgeAuthFailure(req)
    if (!failure.ok) {
      ws.send(JSON.stringify({
        type: 'error',
        requestType: msg?.type,
        error: 'too many failed authentication attempts',
        code: 'rate_limited',
        tier,
        retryAfterSeconds: failure.retryAfterSeconds,
      }))
      return false
    }
  }

  const payload = {
    type: 'error',
    requestType: msg?.type,
    error: verdict.error,
    code: verdict.code,
    tier,
  }
  if (verdict.requiredConfirm) payload.requiredConfirm = verdict.requiredConfirm
  ws.send(JSON.stringify(payload))
  return false
}

export function logAuthUsage(transport, target, tokenKind) {
  if (!tokenKind || tokenKind === 'disabled') return
  log(`Auth accepted (${transport}:${tokenKind}) ${target}`)
}

export function isPrivateWsOutboundMessage(data) {
  return PRIVATE_WS_OUTBOUND_TYPES.has(data?.type)
}
