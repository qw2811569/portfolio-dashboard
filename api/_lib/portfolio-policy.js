import { createHmac, timingSafeEqual } from 'node:crypto'

const PORTFOLIO_POLICIES = Object.freeze({
  me: Object.freeze({
    id: 'me',
    name: '我',
    owner: 'xiaokui',
    compliance_mode: 'retail',
  }),
  demoinsider: Object.freeze({
    id: 'demoinsider',
    name: '示範乙',
    owner: 'demoinsider-chairwoman',
    compliance_mode: 'insider',
  }),
})

export const AUTH_CLAIM_COOKIE_NAMES = ['pf_auth_claim', 'portfolio_auth_claim', 'portfolio_claim']
export const AUTH_CLAIM_ISSUER = 'portfolio-dashboard'
export const AUTH_CLAIM_AUDIENCE = 'portfolio-api'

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

function parseCookieHeader(value) {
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

function decodeJsonClaim(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const candidates = [
    raw,
    (() => {
      try {
        return decodeURIComponent(raw)
      } catch {
        return ''
      }
    })(),
    (() => {
      try {
        return Buffer.from(raw, 'base64url').toString('utf8')
      } catch {
        return ''
      }
    })(),
  ].filter(Boolean)

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      /* try next format */
    }
  }

  return null
}

function getAuthClaimSecret() {
  return String(
    process.env.PORTFOLIO_AUTH_SECRET ||
      process.env.PF_AUTH_SECRET ||
      process.env.AUTH_CLAIM_SECRET ||
      ''
  ).trim()
}

export function isProductionServerRuntime() {
  // SECURITY (SWEEP-39): fail-closed production detection for AUTH/TRUST decisions. Treat the runtime as
  // production if ANY production signal is present. The VMs run under pm2 with only NODE_ENV=production set
  // (APP_ENV/VERCEL_ENV unset; Vercel disconnected). Ignoring NODE_ENV here made this report non-production
  // on the VM, so decodeAuthClaimValue() accepted forged UNSIGNED pf_auth_claim cookies → anonymous admin
  // access. A stray APP_ENV=development must NOT be able to downgrade a NODE_ENV=production host.
  // NOTE: intentionally stricter than local-env.js's env check, which must still load .env.local on the VM.
  if (process.env.VERCEL) return true
  return [process.env.NODE_ENV, process.env.APP_ENV, process.env.VERCEL_ENV]
    .map((value) =>
      String(value || '')
        .trim()
        .toLowerCase()
    )
    .includes('production')
}

function decodeBase64UrlJson(value) {
  try {
    return JSON.parse(Buffer.from(String(value || ''), 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

function signSegments(unsignedToken, secret) {
  return createHmac('sha256', secret).update(unsignedToken).digest('base64url')
}

function signaturesMatch(actual, expected) {
  const actualBuffer = Buffer.from(String(actual || ''))
  const expectedBuffer = Buffer.from(String(expected || ''))
  if (actualBuffer.length !== expectedBuffer.length) return false
  return timingSafeEqual(actualBuffer, expectedBuffer)
}

export function signAuthClaim(
  claim,
  {
    secret = getAuthClaimSecret(),
    now = Math.floor(Date.now() / 1000),
    ttlSeconds = 5 * 60,
    issuer = AUTH_CLAIM_ISSUER,
    audience = AUTH_CLAIM_AUDIENCE,
  } = {}
) {
  if (!secret) throw new Error('PORTFOLIO_AUTH_SECRET is required to sign auth claims')
  const payload = {
    ...claim,
    iss: issuer,
    aud: audience,
    iat: now,
    exp: now + ttlSeconds,
  }
  const headerSegment = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
    'base64url'
  )
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const unsignedToken = `${headerSegment}.${payloadSegment}`
  return `${unsignedToken}.${signSegments(unsignedToken, secret)}`
}

export function verifySignedAuthClaim(
  token,
  {
    secret = getAuthClaimSecret(),
    now = Math.floor(Date.now() / 1000),
    issuer = AUTH_CLAIM_ISSUER,
    audience = AUTH_CLAIM_AUDIENCE,
  } = {}
) {
  if (!secret) return null
  const parts = String(token || '')
    .trim()
    .split('.')
  if (parts.length !== 3) return null

  const [headerSegment, payloadSegment, signature] = parts
  const header = decodeBase64UrlJson(headerSegment)
  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null

  const unsignedToken = `${headerSegment}.${payloadSegment}`
  const expectedSignature = signSegments(unsignedToken, secret)
  if (!signaturesMatch(signature, expectedSignature)) return null

  const payload = decodeBase64UrlJson(payloadSegment)
  if (!payload || payload.iss !== issuer || payload.aud !== audience) return null
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= now) return null
  return payload
}

function decodeAuthClaimValue(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const decodedRaw = (() => {
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  })()
  const signedClaim = verifySignedAuthClaim(decodedRaw)
  if (signedClaim) return signedClaim

  if (isProductionServerRuntime()) return null
  return decodeJsonClaim(raw)
}

/**
 * Non-policy identifiers that name a portfolio already present in PORTFOLIO_POLICIES.
 *
 * The same portfolio is addressed through more than one id space: `9990` is the insider-compressed id for
 * 示範乙 (api/_lib/morning-note.js:28-33 maps it with `policyId: 'demoinsider'`, and :118 returns it for
 * `insider-compressed` view mode). Authorising on the raw request id alone therefore answered 404 for a
 * legitimate caller — the id is real, it just is not the policy-space name.
 *
 * tests/api/portfolio-policy-aliases.test.js pins this table against morning-note's `policyId` mapping so
 * the two cannot drift apart silently.
 */
// null-prototype: a plain object literal resolves inherited keys, so a lookup for `toString` or
// `constructor` returns a Function rather than missing. Two unrelated ids would then normalise to the
// same value and collide.
const PORTFOLIO_ID_ALIASES = Object.freeze(
  Object.assign(Object.create(null), {
    9990: 'demoinsider',
  })
)

/**
 * Resolve any accepted portfolio identifier to its policy-space id.
 * @param {unknown} portfolioId
 * @returns {string} policy-space id, or the trimmed input when it is not an alias
 */
export function resolvePolicyPortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  if (!normalized) return ''
  return Object.hasOwn(PORTFOLIO_ID_ALIASES, normalized)
    ? PORTFOLIO_ID_ALIASES[normalized]
    : normalized
}

export function getPortfolioPolicy(portfolioId) {
  const normalized = resolvePolicyPortfolioId(portfolioId)
  if (!normalized) return null

  // Own-property only. `PORTFOLIO_POLICIES[normalized]` resolved inherited members, so an id named
  // `toString` or `constructor` returned a Function — and `{ ...aFunction }` is `{}`, which is truthy.
  // That made getPortfolioPolicy('toString') answer with an object instead of null, and
  // requirePortfolioOrLocalDev's fallback (`if (portfolio) return portfolio`) then granted on it.
  if (!Object.hasOwn(PORTFOLIO_POLICIES, normalized)) return null
  const policy = PORTFOLIO_POLICIES[normalized]
  return policy ? { ...policy } : null
}

/**
 * Storage key -> policy id, for the per-portfolio metric snapshots under `portfolios/<key>/snapshots/`.
 *
 * The two are separate id spaces and must stay separate. The storage key is what the snapshot lives
 * under; the policy id is what owns it. api/morning-note.js:174-205 already works this way — it
 * authorises on `meta.policyId` while reading with `snapshotKey` — and this table is the same idea for
 * the metric endpoints.
 *
 * Membership is deliberately hand-maintained and code-reviewed. It is NOT derived from
 * `portfolios/active.json` (a scheduling roster that does not exist in the live store — probing it on
 * both local and jcv-dev returns "The requested blob does not exist", and loadActivePortfolioIds()
 * falls back to ["me"]), and NOT from storage existence. Deriving authorisation from either would mean
 * whoever can create a blob can create an owner.
 *
 * A key absent here is not an error: it is a portfolio the server keeps no metrics for. Callers answer
 * a soft-unavailable 200 rather than a 4xx, because the consuming hook turns any non-2xx into an error
 * state (src/hooks/useHoldingsPriceIndex.js:25-26; api/holdings-price-index.js:177 answers
 * `portfolio_not_scoped`). The MDD and benchmark z-score endpoints keep the same shape, though their
 * UI hooks were removed in PR-HPI-6 (#1209).
 *
 * Fail-closed by construction: a value here that is not a real policy id resolves to no policy in
 * requirePortfolio, which answers 404 rather than granting access. tests/api/metric-storage-policy.test.js
 * pins that, and pins this table against PORTFOLIO_POLICIES so the two cannot drift apart.
 */
// null-prototype: a plain object literal resolves inherited members, so a storage key named `toString`
// or `constructor` would answer with a Function from Object.prototype instead of missing — silently
// mapping an unmapped id to something truthy.
const METRIC_STORAGE_POLICY_IDS = Object.freeze(
  Object.assign(Object.create(null), {
    me: 'me',
    // storageKey !== policyId. 示範乙's snapshots live under `portfolios/9990/`, but the policy that owns
    // them is `demoinsider` (api/_lib/morning-note.js:28-33). Authorising on the raw key would 404 the
    // owner; reading with the policy id would point at a prefix that does not exist. Keeping both ids
    // distinct here is also what lets the separation test bite — with only an identity mapping, swapping
    // the read id for the policy id is undetectable.
    9990: 'demoinsider',
  })
)

/**
 * @param {unknown} storageKey the id the snapshot is stored under
 * @returns {string|null} the policy id that owns it, or null when the server keeps no metrics for it
 */
export function resolveMetricStoragePolicyId(storageKey) {
  const normalized = String(storageKey || '').trim()
  if (!normalized) return null
  return Object.hasOwn(METRIC_STORAGE_POLICY_IDS, normalized)
    ? METRIC_STORAGE_POLICY_IDS[normalized]
    : null
}

/** Exposed for the drift test; not part of the request path. */
export function listMetricStorageMappings() {
  return Object.entries(METRIC_STORAGE_POLICY_IDS).map(([storageKey, policyId]) => ({
    storageKey,
    policyId,
  }))
}

export function getPortfolioIdFromRequest(req) {
  const bodyId = req?.body?.portfolioId
  if (bodyId != null && String(bodyId).trim()) {
    return String(bodyId).trim()
  }

  const queryId = req?.query?.portfolioId
  if (queryId != null && String(queryId).trim()) {
    return String(queryId).trim()
  }

  return ''
}

export function getAuthClaimFromRequest(req) {
  const cookies = parseCookieHeader(getHeader(req, 'cookie'))

  for (const cookieName of AUTH_CLAIM_COOKIE_NAMES) {
    const claim = decodeAuthClaimValue(cookies[cookieName])
    if (claim) {
      return claim
    }
  }

  return null
}

export function normalizeAuthClaim(claim) {
  const userId = String(claim?.userId || '').trim()
  const role = String(claim?.role || '')
    .trim()
    .toLowerCase()

  if (!userId || !['admin', 'user'].includes(role)) return null
  return { userId, role }
}
