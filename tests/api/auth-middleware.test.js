import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isAuthorizedApiRequest,
  isLocalRequest,
  withApiAuth,
} from '../../api/_lib/auth-middleware.js'

const ORIGINAL_ENV = { ...process.env }

function remoteRequest(extraHeaders = {}) {
  return { headers: { host: 'portfolio.example.com', ...extraHeaders } }
}

function localhostRequest(host = 'localhost:3002') {
  return { headers: { host } }
}

function createMockResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
    setHeader() {},
    end() {
      return this
    },
  }
}

describe('api/_lib/auth-middleware', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    delete process.env.VERCEL
    delete process.env.APP_ENV
    delete process.env.VERCEL_ENV
    delete process.env.VITEST
    delete process.env.NODE_ENV
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.CRON_SECRET
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  // ── App-env precedence (APP_ENV > VERCEL_ENV > NODE_ENV) ──
  it('uses APP_ENV production before legacy VERCEL_ENV', () => {
    process.env.APP_ENV = 'production'
    process.env.VERCEL_ENV = 'development'
    expect(isLocalRequest(remoteRequest())).toBe(false)
  })

  it('is fail-closed: a production signal in ANY of APP_ENV / VERCEL_ENV / NODE_ENV disables the bypass', () => {
    // SWEEP-39: production detection is fail-closed, so a stray APP_ENV=development can NOT downgrade a host
    // that any other signal marks as production. (Previously APP_ENV took precedence, which was itself a
    // downgrade risk.)
    process.env.APP_ENV = 'development'
    process.env.VERCEL_ENV = 'production'
    expect(isLocalRequest(localhostRequest())).toBe(false)
    expect(isLocalRequest(remoteRequest())).toBe(false)
  })

  it('falls back to legacy VERCEL_ENV when APP_ENV is missing', () => {
    process.env.VERCEL_ENV = 'production'
    expect(isLocalRequest(remoteRequest())).toBe(false)
  })

  // ── SECURITY (SWEEP-39): the localhost bypass must never fire in production ──
  // The production VMs run under pm2 with only NODE_ENV=production set (APP_ENV/VERCEL_ENV unset, Vercel
  // disconnected). getAppEnv() previously ignored NODE_ENV and defaulted to 'development', so
  // isLocalRequest() returned true for EVERY request → anonymous internet callers were treated as
  // authenticated behind the public nginx /api/ proxy.
  it('SECURITY: on the production VM (NODE_ENV=production) an anonymous external request is NOT local nor authorized', () => {
    process.env.NODE_ENV = 'production' // APP_ENV / VERCEL_ENV / VERCEL all unset — the real VM env
    expect(isLocalRequest(remoteRequest())).toBe(false)
    expect(isAuthorizedApiRequest(remoteRequest())).toBe(false)
  })

  it('SECURITY: VITEST cannot bypass authorization in production', () => {
    process.env.NODE_ENV = 'production'
    process.env.VITEST = '1'

    expect(isAuthorizedApiRequest(remoteRequest())).toBe(false)
  })

  it('SECURITY: production VITEST returns a real 401 response before the guarded handler', async () => {
    process.env.NODE_ENV = 'production'
    process.env.VITEST = '1'
    const guarded = withApiAuth((_req, res) => res.status(200).json({ guarded: 'reached' }))
    const response = createMockResponse()

    await guarded({ method: 'GET', ...remoteRequest() }, response)

    expect(response.statusCode).toBe(401)
    expect(response.body).toEqual({ error: 'Unauthorized' })
  })

  // B2a QA (Codex-as-Qwen §4 gap 2): the VITEST guard keys off isProductionServerRuntime(), which fires on
  // ANY production signal. Pin every signal × VITEST so a future change that only checks NODE_ENV can't
  // silently re-open the bypass on a VERCEL/APP_ENV/VERCEL_ENV-flagged host.
  it.each([
    ['NODE_ENV', 'production'],
    ['VERCEL', '1'],
    ['APP_ENV', 'production'],
    ['VERCEL_ENV', 'production'],
  ])('SECURITY: VITEST cannot bypass auth when %s marks production', (signal, value) => {
    process.env[signal] = value
    process.env.VITEST = '1'

    expect(isAuthorizedApiRequest(remoteRequest())).toBe(false)
  })

  it('non-production keeps the VITEST test bypass so the suite itself stays authorized', () => {
    // Sanity counter-test: with no production signal, VITEST still grants the dev/test bypass — this is the
    // behavior thousands of existing tests rely on, and the guard must not close it outside production.
    process.env.VITEST = '1'
    expect(isAuthorizedApiRequest(remoteRequest())).toBe(true)
  })

  it('SECURITY: a spoofed Host / X-Forwarded-Host: localhost cannot forge local trust in production', () => {
    process.env.NODE_ENV = 'production'
    // nginx passes a client-controlled Host through; getRequestHost also reads X-Forwarded-Host.
    expect(isLocalRequest({ headers: { host: 'localhost' } })).toBe(false)
    expect(isLocalRequest({ headers: { host: '127.0.0.1' } })).toBe(false)
    expect(isLocalRequest(remoteRequest({ 'x-forwarded-host': 'localhost' }))).toBe(false)
    expect(isAuthorizedApiRequest(remoteRequest({ 'x-forwarded-host': '127.0.0.1' }))).toBe(false)
  })

  it('SECURITY: a forged UNSIGNED pf_auth_claim admin cookie is rejected on the production VM', () => {
    // The parallel bypass: withApiAuth also accepts a signed auth claim. decodeAuthClaimValue() only
    // rejects UNSIGNED JSON claims when isProductionServerRuntime() is true — which (before SWEEP-39) it was
    // NOT on the VM (NODE_ENV=production but APP_ENV/VERCEL_ENV unset), so a raw forged cookie granted admin.
    process.env.NODE_ENV = 'production'
    const forgedCookie =
      'pf_auth_claim=' + encodeURIComponent(JSON.stringify({ userId: 'attacker', role: 'admin' }))
    expect(isAuthorizedApiRequest(remoteRequest({ cookie: forgedCookie }))).toBe(false)
    expect(isAuthorizedApiRequest({ headers: { host: 'localhost', cookie: forgedCookie } })).toBe(
      false
    )
  })

  it('SECURITY: APP_ENV=development cannot downgrade a NODE_ENV=production host (fail-closed)', () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_ENV = 'development'
    expect(isLocalRequest(remoteRequest({ 'x-forwarded-host': 'localhost' }))).toBe(false)
    expect(isLocalRequest(localhostRequest())).toBe(false)
    const forgedCookie = 'pf_auth_claim=' + encodeURIComponent(JSON.stringify({ role: 'admin' }))
    expect(isAuthorizedApiRequest(remoteRequest({ cookie: forgedCookie }))).toBe(false)
  })

  it('on-box cron authenticates by internal bearer token in production (bridge token OR CRON_SECRET)', () => {
    process.env.NODE_ENV = 'production'
    // The VM's CRON_SECRET differs from the (empty) BRIDGE_INTERNAL_TOKEN, so the cron secret itself must be
    // accepted — otherwise closing the localhost bypass would 401 every systemd cron unit.
    process.env.CRON_SECRET = 'sixteen-char-cron-secret'
    process.env.BRIDGE_AUTH_TOKEN = 'a-different-bridge-token'
    const cronViaCronSecret = {
      headers: { host: '127.0.0.1:3000', authorization: 'Bearer sixteen-char-cron-secret' },
    }
    const cronViaBridge = {
      headers: { host: '127.0.0.1:3000', authorization: 'Bearer a-different-bridge-token' },
    }
    expect(isAuthorizedApiRequest(cronViaCronSecret)).toBe(true)
    expect(isAuthorizedApiRequest(cronViaBridge)).toBe(true)
    // ...but a wrong token, or none, is rejected (no localhost bypass to lean on).
    expect(
      isAuthorizedApiRequest({ headers: { host: '127.0.0.1:3000', authorization: 'Bearer nope' } })
    ).toBe(false)
    expect(isAuthorizedApiRequest({ headers: { host: '127.0.0.1:3000' } })).toBe(false)
  })

  it('accepts only an exact internal token without throwing on length mismatches', () => {
    process.env.NODE_ENV = 'production'
    process.env.BRIDGE_INTERNAL_TOKEN = '0123456789abcdef'

    expect(
      isAuthorizedApiRequest(remoteRequest({ authorization: 'Bearer 0123456789abcdef' }))
    ).toBe(true)
    expect(
      isAuthorizedApiRequest(remoteRequest({ authorization: 'Bearer fedcba9876543210' }))
    ).toBe(false)
    expect(() =>
      isAuthorizedApiRequest(remoteRequest({ authorization: 'Bearer too-short' }))
    ).not.toThrow()
    expect(isAuthorizedApiRequest(remoteRequest({ authorization: 'Bearer too-short' }))).toBe(false)
  })

  it('returns 200 for the exact internal token and 401 for an equal-length wrong token', async () => {
    process.env.NODE_ENV = 'production'
    process.env.VITEST = '1'
    process.env.BRIDGE_INTERNAL_TOKEN = '0123456789abcdef'
    const guarded = withApiAuth((_req, res) => res.status(200).json({ ok: true }))

    const accepted = createMockResponse()
    await guarded(
      {
        method: 'GET',
        ...remoteRequest({ authorization: 'Bearer 0123456789abcdef' }),
      },
      accepted
    )
    expect(accepted.statusCode).toBe(200)
    expect(accepted.body).toEqual({ ok: true })

    const rejected = createMockResponse()
    await guarded(
      {
        method: 'GET',
        ...remoteRequest({ authorization: 'Bearer fedcba9876543210' }),
      },
      rejected
    )
    expect(rejected.statusCode).toBe(401)
    expect(rejected.body).toEqual({ error: 'Unauthorized' })
  })

  it('local dev (no prod env) trusts a genuine localhost / 127.0.0.1 request', () => {
    // No production signal → isProductionServerRuntime() false → host-based localhost trust (dev machine,
    // not internet-exposed).
    expect(isLocalRequest(localhostRequest('localhost:3002'))).toBe(true)
    expect(isLocalRequest(localhostRequest('127.0.0.1:3002'))).toBe(true)
    expect(isLocalRequest(localhostRequest('192.168.1.5'))).toBe(true)
    // but not a remote host, even in dev
    expect(isLocalRequest(remoteRequest())).toBe(false)
  })
})
