import { timingSafeEqual } from 'node:crypto'
import { loadLocalEnvIfPresent } from '../_lib/local-env.js'
import { signAuthClaim } from '../_lib/portfolio-policy.js'

// Constant-time secret compare — avoids a timing side-channel on the proxy secret
// (Qwen security review #1). timingSafeEqual throws on unequal lengths, so bail early
// when they differ (the proxy secret length is not sensitive).
function secretsMatch(presented, expected) {
  const a = Buffer.from(String(presented || ''), 'utf8')
  const b = Buffer.from(String(expected || ''), 'utf8')
  if (a.length === 0 || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// Browser session length. The app re-bootstraps on every page load (main.jsx), so this only
// bounds how long a *left-open* tab stays authenticated before its portfolio calls 401 again.
// 900s (15 min) was too short for a dashboard; 8h covers a normal work session. (The cron's
// per-request claim in generate-daily-analysis stays short at 900s — it's a single call.)
const CLAIM_TTL_SECONDS = 8 * 60 * 60
// Fail closed: no default allowlist (Qwen security review #3). If JCV_ALLOWED_USERS is unset,
// bootstrap 401s rather than silently signing for a guessed identity. The VM must set it
// explicitly, mapping the nginx basic-auth user → the real portfolio owner.
const DEFAULT_ALLOWED_USERS = ''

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

function parseAllowedUserEntry(entry) {
  const raw = String(entry || '').trim()
  if (!raw) return null

  const separatorIndex = (() => {
    const colon = raw.indexOf(':')
    const equals = raw.indexOf('=')
    if (colon < 0) return equals
    if (equals < 0) return colon
    return Math.min(colon, equals)
  })()

  if (separatorIndex < 0) return { proxyUser: raw, owner: raw }

  const proxyUser = raw.slice(0, separatorIndex).trim()
  const owner = raw.slice(separatorIndex + 1).trim()
  if (!proxyUser || !owner) return null
  return { proxyUser, owner }
}

function getAllowedUserOwnerMap() {
  const raw = String(process.env.JCV_ALLOWED_USERS || DEFAULT_ALLOWED_USERS)
  const entries = raw.split(',').map(parseAllowedUserEntry).filter(Boolean)

  return new Map(entries.map(({ proxyUser, owner }) => [proxyUser, owner]))
}

function isTruthyEnv(value) {
  return ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  )
}

function isFalseyEnv(value) {
  return ['0', 'false', 'no', 'off'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  )
}

function shouldUseSecureCookie() {
  const explicit = process.env.JCV_COOKIE_SECURE || process.env.COOKIE_SECURE
  if (isTruthyEnv(explicit)) return true
  if (isFalseyEnv(explicit)) return false

  return [
    process.env.JCV_PUBLIC_ORIGIN,
    process.env.APP_ORIGIN,
    process.env.PUBLIC_ORIGIN,
    process.env.PORTFOLIO_BASE_URL,
  ].some((value) =>
    String(value || '')
      .trim()
      .toLowerCase()
      .startsWith('https://')
  )
}

function buildAuthClaimCookie(claim) {
  const attributes = [
    `pf_auth_claim=${encodeURIComponent(claim)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${CLAIM_TTL_SECONDS}`,
  ]
  if (shouldUseSecureCookie()) attributes.push('Secure')
  return attributes.join('; ')
}

function unauthorized(res) {
  return res.status(401).json({ error: 'Unauthorized' })
}

async function handler(req, res) {
  loadLocalEnvIfPresent()

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const expectedProxySecrets = [process.env.JCV_PROXY_SECRET, process.env.JCV_PROXY_SECRET_NEXT]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  const presentedProxySecret = String(getHeader(req, 'x-jcv-proxy-secret') || '').trim()
  const proxySecretMatches = expectedProxySecrets
    .map((expected) => secretsMatch(presentedProxySecret, expected))
    .some(Boolean)
  if (!proxySecretMatches) {
    return unauthorized(res)
  }

  const proxyUser = String(getHeader(req, 'x-jcv-authenticated-user') || '').trim()
  const owner = getAllowedUserOwnerMap().get(proxyUser)
  if (!owner) {
    return unauthorized(res)
  }

  const secret = String(process.env.PORTFOLIO_AUTH_SECRET || '').trim()
  if (!secret) {
    return res.status(500).json({ error: 'PORTFOLIO_AUTH_SECRET is required' })
  }

  const claim = signAuthClaim(
    { userId: owner, role: 'user' },
    { secret, ttlSeconds: CLAIM_TTL_SECONDS }
  )
  res.setHeader('Set-Cookie', buildAuthClaimCookie(claim))
  res.setHeader('Cache-Control', 'no-store')
  return res.status(200).json({ ok: true })
}

export default handler
