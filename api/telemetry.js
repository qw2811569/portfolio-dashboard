// @ts-check

import { createHash } from 'node:crypto'
import {
  createLoginRateLimiter,
  getLoginAttemptIdentity,
} from '../agent-bridge-standalone/lib/auth-tiers.mjs'
import { resolveDegradedFreshness } from '../src/lib/freshness.js'
import { hasValidOperatorToken } from './_lib/auth-middleware.js'
import { getAuthClaimFromRequest, normalizeAuthClaim } from './_lib/portfolio-policy.js'
import {
  readTelemetryWithMeta,
  readTelemetryWithVersion,
  writeTelemetryIfVersion,
} from './_lib/telemetry-store.js'

const TELEMETRY_LIMIT = 200
const TELEMETRY_TENANT_LIMIT = 50
const MAX_RETRIES = 5
const UNTRUSTED_POST_MAX_ENTRIES = 10
const OPERATOR_POST_MAX_ENTRIES = 50
const TELEMETRY_POST_MAX_BODY_BYTES = 50 * 1024
const MAX_CLIENT_CLOCK_SKEW_MS = 5 * 60 * 1000
const TELEMETRY_FIELD_LIMITS = Object.freeze({
  id: 160,
  kind: 80,
  errorName: 120,
  errorMessage: 4_000,
  stack: 16_000,
  contextBytes: 16 * 1024,
})

const untrustedTelemetryPostLimiter = createLoginRateLimiter({
  maxAttempts: 10,
  windowMs: 60 * 1000,
  lockoutMs: 60 * 1000,
  retryAfterSeconds: 60,
})

function createHttpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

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

// Route operator auth through the shared timing-safe verifier (B2a). Only bridge operator tokens
// qualify here; CRON_SECRET remains valid for cron-specific routes but cannot read telemetry.
function hasValidBearerBridgeToken(req) {
  return hasValidOperatorToken(req)
}

function getTelemetryIdentity(req) {
  return getLoginAttemptIdentity({
    remoteAddress:
      req?.socket?.remoteAddress || req?.connection?.remoteAddress || req?.ip || 'unknown',
    forwardedFor: getHeader(req, 'x-forwarded-for'),
  })
}

function getTelemetryRateIdentityKey(req) {
  const identity = getTelemetryIdentity(req)
  const remote = identity.remoteAddress
  const loopbackProxy = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  if (!loopbackProxy) return remote

  // nginx appends the real peer to the RIGHT of any client-supplied XFF.
  // Trust that last hop only when the socket peer is the local reverse proxy;
  // otherwise ignore XFF so a direct caller cannot rotate a forged header.
  const forwarded = String(getHeader(req, 'x-forwarded-for') || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return forwarded.at(-1) || remote
}

function getTelemetryPrincipal(req) {
  if (hasValidBearerBridgeToken(req)) {
    return { kind: 'operator', tenantId: 'operator' }
  }

  const claim = normalizeAuthClaim(getAuthClaimFromRequest(req))
  if (claim) {
    return { kind: 'dashboard', tenantId: `user:${claim.userId}` }
  }

  // Anonymous bootstrap diagnostics remain supported, but their tenant is
  // server-derived and pseudonymous. Never trust a client-supplied tenant id
  // or persist the raw IP address in a diagnostic entry.
  const rateIdentity = getTelemetryRateIdentityKey(req)
  const digest = createHash('sha256').update(rateIdentity).digest('hex').slice(0, 24)
  return { kind: 'anonymous', tenantId: `anonymous:${digest}` }
}

function logTelemetryReject(req, reason, details = {}) {
  const identity = getTelemetryIdentity(req)
  const ua = String(getHeader(req, 'user-agent') || '')
    .replace(/\s+/g, ' ')
    .slice(0, 200)
  const forwarded = identity.forwardedFor ? ` xff=${identity.forwardedFor}` : ''
  const extra = Object.entries(details)
    .filter(([, value]) => value != null && value !== '')
    .map(([key, value]) => ` ${key}=${JSON.stringify(value)}`)
    .join('')
  console.warn(
    `[api/telemetry] rejected reason=${reason} ip=${identity.ip} remote=${identity.remoteAddress}${forwarded} ua=${JSON.stringify(ua)}${extra}`
  )
}

function normalizeHost(value) {
  return String(value || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
}

function headerUrlHost(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    return new URL(raw).host.toLowerCase()
  } catch {
    return ''
  }
}

function isSameOriginTelemetryPost(req) {
  const host = normalizeHost(getHeader(req, 'host'))
  if (!host) return false

  const origin = String(getHeader(req, 'origin') || '').trim()
  const referer = String(getHeader(req, 'referer') || '').trim()
  return headerUrlHost(origin) === host || headerUrlHost(referer) === host
}

function byteLengthForBody(body) {
  if (body == null) return 0
  if (Buffer.isBuffer(body)) return body.length
  if (typeof body === 'string') return Buffer.byteLength(body, 'utf8')
  return Buffer.byteLength(JSON.stringify(body), 'utf8')
}

async function readRequestBody(req, { maxBytes = null } = {}) {
  const contentLength = Number(getHeader(req, 'content-length'))
  if (maxBytes != null && Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw createHttpError(413, 'request body too large')
  }

  if (req?.body != null) {
    if (maxBytes != null && byteLengthForBody(req.body) > maxBytes) {
      throw createHttpError(413, 'request body too large')
    }
    if (Buffer.isBuffer(req.body)) {
      const raw = req.body.toString('utf8').trim()
      return raw ? JSON.parse(raw) : {}
    }
    if (typeof req.body === 'string') {
      const raw = req.body.trim()
      return raw ? JSON.parse(raw) : {}
    }
    if (typeof req.body === 'object') return req.body
    return {}
  }

  if (typeof req?.on !== 'function') return {}

  const chunks = []
  let received = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    received += buffer.length
    if (maxBytes != null && received > maxBytes) {
      throw createHttpError(413, 'request body too large')
    }
    chunks.push(buffer)
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isBoundedString(value, maxLength, { optional = false } = {}) {
  if (value == null) return optional
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

function jsonByteLength(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function hasSafeContextShape(value, depth = 0) {
  if (depth > 4) return false
  if (value == null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 4_000
  if (Array.isArray(value)) {
    return value.length <= 20 && value.every((item) => hasSafeContextShape(item, depth + 1))
  }
  if (!isPlainRecord(value)) return false
  const entries = Object.entries(value)
  return (
    entries.length <= 50 &&
    entries.every(([key, item]) => key.length <= 120 && hasSafeContextShape(item, depth + 1))
  )
}

function validateDiagnosticEntry(value, nowMs) {
  if (!isPlainRecord(value)) return false
  if (!isBoundedString(value.id, TELEMETRY_FIELD_LIMITS.id)) return false
  if (!isBoundedString(value.kind, TELEMETRY_FIELD_LIMITS.kind)) return false
  const timestampMs = Date.parse(value.timestamp)
  if (
    !isBoundedString(value.timestamp, 64) ||
    !Number.isFinite(timestampMs) ||
    timestampMs > nowMs + MAX_CLIENT_CLOCK_SKEW_MS
  ) {
    return false
  }
  if (!['warn', 'error'].includes(value.level)) return false
  if (!isPlainRecord(value.error)) return false
  if (!isBoundedString(value.error.name, TELEMETRY_FIELD_LIMITS.errorName)) return false
  if (!isBoundedString(value.error.message, TELEMETRY_FIELD_LIMITS.errorMessage)) return false
  if (
    value.error.stack != null &&
    (typeof value.error.stack !== 'string' ||
      value.error.stack.length > TELEMETRY_FIELD_LIMITS.stack)
  ) {
    return false
  }
  if (!isPlainRecord(value.context) || !hasSafeContextShape(value.context)) return false
  return jsonByteLength(value.context) <= TELEMETRY_FIELD_LIMITS.contextBytes
}

function validateTelemetryEntries(body, maxEntries) {
  if (!isPlainRecord(body) || !isPlainRecord(body.data) || !Array.isArray(body.data.entries)) {
    return { ok: false, code: 'invalid_payload' }
  }
  const entries = body.data.entries
  if (entries.length === 0) return { ok: false, code: 'empty_entries' }
  if (entries.length > maxEntries) return { ok: false, code: 'too_many_entries' }
  const nowMs = Date.now()
  if (!entries.every((entry) => validateDiagnosticEntry(entry, nowMs))) {
    return { ok: false, code: 'invalid_entries' }
  }
  return { ok: true, entries }
}

function normalizeTenantId(value) {
  const normalized = String(value || '').trim()
  return normalized ? normalized.slice(0, 200) : 'legacy'
}

function normalizeStoredContext(value) {
  if (!isPlainRecord(value) || !hasSafeContextShape(value)) {
    return { omitted: 'invalid_context' }
  }
  if (jsonByteLength(value) <= TELEMETRY_FIELD_LIMITS.contextBytes) return value
  return { omitted: 'context_too_large' }
}

function normalizeDiagnosticEntry(value, { tenantId = null, receivedAt = null } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = String(value.kind || 'unknown')
    .trim()
    .slice(0, TELEMETRY_FIELD_LIMITS.kind)
  const timestamp = String(value.timestamp || new Date().toISOString()).trim()
  const error =
    value.error && typeof value.error === 'object' && !Array.isArray(value.error)
      ? {
          name: String(value.error.name || 'RuntimeDiagnostic')
            .trim()
            .slice(0, TELEMETRY_FIELD_LIMITS.errorName),
          message: String(value.error.message || 'unknown')
            .trim()
            .slice(0, TELEMETRY_FIELD_LIMITS.errorMessage),
          stack:
            typeof value.error.stack === 'string'
              ? value.error.stack.slice(0, TELEMETRY_FIELD_LIMITS.stack)
              : null,
        }
      : {
          name: 'RuntimeDiagnostic',
          message: String(value.error || 'unknown').slice(0, TELEMETRY_FIELD_LIMITS.errorMessage),
          stack: null,
        }

  return {
    id: String(value.id || `${timestamp}-${Math.random().toString(16).slice(2, 8)}`).slice(
      0,
      TELEMETRY_FIELD_LIMITS.id
    ),
    tenantId: normalizeTenantId(tenantId || value.tenantId),
    receivedAt:
      receivedAt ||
      (typeof value.receivedAt === 'string' && Number.isFinite(Date.parse(value.receivedAt))
        ? value.receivedAt
        : null),
    kind,
    timestamp,
    level: ['warn', 'error'].includes(String(value.level || '').trim())
      ? String(value.level).trim()
      : 'error',
    error,
    context: normalizeStoredContext(value.context),
  }
}

function normalizeTelemetryEntries(entries, { tenantId = null, receivedAt = null } = {}) {
  const seen = new Set()
  const tenantCounts = new Map()
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeDiagnosticEntry(entry, { tenantId, receivedAt }))
    .filter(Boolean)
    .filter((entry) => {
      const identity = `${entry.tenantId}\0${entry.id}`
      if (seen.has(identity)) return false
      seen.add(identity)
      return true
    })
    .sort((left, right) => {
      const leftReceivedAt = Date.parse(left.receivedAt) || 0
      const rightReceivedAt = Date.parse(right.receivedAt) || 0
      if (leftReceivedAt && rightReceivedAt) return rightReceivedAt - leftReceivedAt
      if (leftReceivedAt) return -1
      if (rightReceivedAt) return 1
      const leftTime = Date.parse(left.timestamp) || 0
      const rightTime = Date.parse(right.timestamp) || 0
      return rightTime - leftTime
    })
    .filter((entry) => {
      // Pre-tenancy rows have no server-stamped tenant and all normalize to `legacy`.
      // Keep the historical global retention behavior for those rows; no new request
      // can create a legacy row because POST always supplies a server-derived tenant.
      if (entry.tenantId === 'legacy') return true
      const count = tenantCounts.get(entry.tenantId) || 0
      if (count >= TELEMETRY_TENANT_LIMIT) return false
      tenantCounts.set(entry.tenantId, count + 1)
      return true
    })
    .slice(0, TELEMETRY_LIMIT)
}

function extractTelemetryEntries(payload) {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object' && Array.isArray(payload.entries)) {
    return payload.entries
  }
  return []
}

function normalizeTelemetryReadMeta(meta) {
  const record = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  return {
    source: record.source || null,
    degraded: record.degraded === true,
    degradedReason: record.degradedReason || null,
    cacheUpdatedAt: record.cacheUpdatedAt || null,
    remoteGeneration: record.remoteGeneration == null ? null : String(record.remoteGeneration),
    writable: record.writable !== false,
  }
}

function latestTelemetryTimestamp(entries) {
  let latest = null
  let latestMs = 0
  const nowMs = Date.now()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const trustedTimestamp = entry?.receivedAt || entry?.timestamp
    const timestamp = String(trustedTimestamp || '').trim()
    const parsed = Math.min(Date.parse(timestamp), nowMs)
    if (!Number.isFinite(parsed) || parsed < latestMs) continue
    latest = new Date(parsed).toISOString()
    latestMs = parsed
  }
  return latest
}

function resolveTelemetryStorageMeta(readMeta, entries) {
  const meta = normalizeTelemetryReadMeta(readMeta)
  const latestTimestamp = latestTelemetryTimestamp(entries)
  // `resolveDegradedFreshness` is response metadata only (`storage.freshness`).
  // Do not use it to suppress/blackout GET recent; read-path transient arbitration
  // must serve last-known entries + degraded metadata instead of rejecting as empty.
  const freshness = resolveDegradedFreshness({
    payload: latestTimestamp ? { generatedAt: latestTimestamp } : null,
    sidecar: {
      updatedAt: meta.cacheUpdatedAt,
      remoteGeneration: meta.remoteGeneration,
    },
    storeType: 'intraday',
  })

  return {
    ...meta,
    lastKnown: meta.degraded === true && entries.length > 0,
    freshness,
  }
}

function enforceUntrustedTelemetryPost(req, principal) {
  if (!isSameOriginTelemetryPost(req)) {
    logTelemetryReject(req, 'cross_origin')
    return { ok: false, status: 403, body: { error: 'cross-origin telemetry rejected' } }
  }

  const limit = untrustedTelemetryPostLimiter.recordFailure(principal.tenantId)
  if (!limit.ok) {
    logTelemetryReject(req, 'rate_limited', { attempts: limit.attempts })
    return {
      ok: false,
      status: 429,
      headers: { 'Retry-After': String(limit.retryAfterSeconds || 60) },
      body: {
        error: 'too many telemetry requests',
        retryAfterSeconds: limit.retryAfterSeconds || 60,
      },
    }
  }

  return { ok: true }
}

async function handler(req, res) {
  try {
    const principal = getTelemetryPrincipal(req)
    const operator = principal.kind === 'operator'

    if (req.method === 'GET') {
      if (!operator) {
        const status = principal.kind === 'dashboard' ? 403 : 401
        logTelemetryReject(req, status === 403 ? 'forbidden_get' : 'unauthorized_get')
        return res.status(status).json({ error: status === 403 ? 'Forbidden' : 'Unauthorized' })
      }

      const action = req.query?.action || 'recent'
      if (action !== 'recent') {
        return res.status(400).json({ error: '未知 action' })
      }

      const current = await readTelemetryWithMeta()
      const entries = normalizeTelemetryEntries(extractTelemetryEntries(current?.payload))
      const storage = resolveTelemetryStorageMeta(current?.meta, entries)
      return res.status(200).json({
        entries: entries.slice(0, 50),
        degraded: storage.degraded,
        storage,
      })
    }

    if (req.method === 'POST') {
      const untrustedVerdict = operator
        ? { ok: true }
        : enforceUntrustedTelemetryPost(req, principal)
      if (!untrustedVerdict.ok) {
        if (untrustedVerdict.headers) {
          Object.entries(untrustedVerdict.headers).forEach(([key, value]) => {
            res.setHeader(key, value)
          })
        }
        return res.status(untrustedVerdict.status).json(untrustedVerdict.body)
      }

      const body = await readRequestBody(req, { maxBytes: TELEMETRY_POST_MAX_BODY_BYTES })
      const { action, data } = body || {}
      if (action !== 'capture-diagnostics') {
        return res.status(400).json({ error: '未知 action' })
      }

      const validation = validateTelemetryEntries(
        body,
        operator ? OPERATOR_POST_MAX_ENTRIES : UNTRUSTED_POST_MAX_ENTRIES
      )
      if (!validation.ok) {
        const tooMany = validation.code === 'too_many_entries'
        logTelemetryReject(req, validation.code, {
          entries: Array.isArray(data?.entries) ? data.entries.length : null,
        })
        return res.status(tooMany ? 413 : 400).json({
          error: tooMany ? 'too many telemetry entries' : 'invalid telemetry payload',
        })
      }

      const incoming = normalizeTelemetryEntries(validation.entries, {
        tenantId: principal.tenantId,
        // The event timestamp remains useful client context, but ordering and
        // retention must use a server-trusted ingestion time. Otherwise a
        // tenant can submit year-2099 rows and starve every other tenant from
        // the operator's recent feed.
        receivedAt: new Date().toISOString(),
      })
      for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
        const current = (await readTelemetryWithVersion()) || { payload: [], versionToken: null }
        const merged = normalizeTelemetryEntries([
          ...incoming,
          ...extractTelemetryEntries(current.payload),
        ])
        const result = await writeTelemetryIfVersion(merged, current.versionToken)
        if (result.ok) {
          return res.status(200).json({
            ok: true,
            accepted: incoming.length,
            stored: merged.length,
            attempts: attempt + 1,
          })
        }
        if (result.code !== 'VERSION_CONFLICT') {
          return res.status(500).json({ error: result.error || 'write failed' })
        }
      }

      return res.status(409).json({ error: 'CAS retries exhausted' })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  } catch (error) {
    if (error?.status === 413) {
      logTelemetryReject(req, 'body_too_large')
      return res.status(413).json({ error: error.message || 'request body too large' })
    }
    if (error instanceof SyntaxError) {
      logTelemetryReject(req, 'invalid_json')
      return res.status(400).json({ error: 'invalid telemetry payload' })
    }
    return res
      .status(error?.status || 500)
      .json({ error: error?.message || 'telemetry handler failed' })
  }
}

export function _resetTelemetryRateLimiterForTest() {
  untrustedTelemetryPostLimiter.clear()
}

export default handler
