// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import handler from '../../api/session/bootstrap.js'
import { verifySignedAuthClaim } from '../../api/_lib/portfolio-policy.js'

const ORIGINAL_ENV = { ...process.env }

function createMockResponse() {
  return {
    headers: {},
    statusCode: 200,
    payload: null,
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
  }
}

function extractCookieValue(setCookie, name) {
  const match = String(setCookie || '').match(new RegExp(`${name}=([^;]+)`))
  return match ? decodeURIComponent(match[1]) : ''
}

describe('api/session/bootstrap', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.VITEST = 'true'
    process.env.JCV_PROXY_SECRET = 'proxy-secret'
    delete process.env.JCV_PROXY_SECRET_NEXT
    process.env.PORTFOLIO_AUTH_SECRET = 'portfolio-auth-secret'
    process.env.JCV_ALLOWED_USERS = 'xiaokui'
    delete process.env.JCV_PUBLIC_ORIGIN
    delete process.env.APP_ORIGIN
    delete process.env.PUBLIC_ORIGIN
    delete process.env.PORTFOLIO_BASE_URL
    delete process.env.JCV_COOKIE_SECURE
    delete process.env.COOKIE_SECURE
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('rejects requests without or with a mismatched X-JCV-Proxy-Secret and does not set a cookie', async () => {
    const headerCases = [
      { 'x-jcv-authenticated-user': 'xiaokui' },
      {
        'x-jcv-proxy-secret': 'wrong-secret',
        'x-jcv-authenticated-user': 'xiaokui',
      },
    ]

    for (const headers of headerCases) {
      const req = { method: 'POST', headers }
      const res = createMockResponse()

      await handler(req, res)

      expect(res.statusCode).toBe(401)
      expect(res.payload).toEqual({ error: 'Unauthorized' })
      expect(res.headers).not.toHaveProperty('Set-Cookie')
    }
  })

  it('accepts JCV_PROXY_SECRET_NEXT during a zero-auth-failure rotation window', async () => {
    process.env.JCV_PROXY_SECRET_NEXT = 'next-proxy-secret'
    const req = {
      method: 'POST',
      headers: {
        'x-jcv-proxy-secret': 'next-proxy-secret',
        'x-jcv-authenticated-user': 'xiaokui',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true })
    expect(res.headers).toHaveProperty('Set-Cookie')
  })

  it.each([
    ['unset', undefined, undefined],
    ['empty', '   ', '\t'],
  ])('fails closed when both proxy secrets are %s', async (_label, current, next) => {
    if (current === undefined) delete process.env.JCV_PROXY_SECRET
    else process.env.JCV_PROXY_SECRET = current
    if (next === undefined) delete process.env.JCV_PROXY_SECRET_NEXT
    else process.env.JCV_PROXY_SECRET_NEXT = next

    const req = {
      method: 'POST',
      headers: {
        'x-jcv-proxy-secret': 'proxy-secret',
        'x-jcv-authenticated-user': 'xiaokui',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(res.headers).not.toHaveProperty('Set-Cookie')
  })

  it('fails closed when JCV_ALLOWED_USERS is unset even with a correct proxy secret (Qwen review #3)', async () => {
    delete process.env.JCV_ALLOWED_USERS // no allowlist → no user may bootstrap
    const req = {
      method: 'POST',
      headers: { 'x-jcv-proxy-secret': 'proxy-secret', 'x-jcv-authenticated-user': 'xiaokui' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(401)
    expect(res.headers).not.toHaveProperty('Set-Cookie')
  })

  it('sets a short-lived pf_auth_claim cookie for a request with the correct proxy secret and allowlisted user', async () => {
    process.env.JCV_PUBLIC_ORIGIN = 'https://portfolio.example.com'
    const req = {
      method: 'POST',
      headers: {
        'x-jcv-proxy-secret': 'proxy-secret',
        'x-jcv-authenticated-user': 'xiaokui',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    const setCookie = res.headers['Set-Cookie']
    const claim = verifySignedAuthClaim(extractCookieValue(setCookie, 'pf_auth_claim'), {
      secret: 'portfolio-auth-secret',
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true })
    expect(setCookie).toContain('pf_auth_claim=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/')
    expect(setCookie).toContain('Max-Age=28800') // 8h browser session (re-bootstrapped each load)
    expect(setCookie).toContain('Secure')
    expect(claim).toMatchObject({
      userId: 'xiaokui',
      role: 'user',
      iss: 'portfolio-dashboard',
      aud: 'portfolio-api',
    })
  })
})
