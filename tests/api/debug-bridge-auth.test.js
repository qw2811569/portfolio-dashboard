import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'
import handler from '../../api/debug-bridge-auth.js'

const ORIGINAL_ENV = { ...process.env }
const OPERATOR_TOKEN = 'debug-bridge-operator-token'

function createMockResponse() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value
    },
    end() {
      return this
    },
  }
}

function request(headers = {}) {
  return {
    method: 'GET',
    headers: {
      host: 'portfolio.example.test',
      ...headers,
    },
  }
}

describe('api/debug-bridge-auth operator boundary', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.NODE_ENV = 'production'
    process.env.VITEST = '1'
    process.env.BRIDGE_AUTH_TOKEN = OPERATOR_TOKEN
    process.env.BRIDGE_BASE_URL = 'https://bridge.internal.example.test'
    process.env.PORTFOLIO_AUTH_SECRET = 'debug-bridge-dashboard-claim-secret'
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('returns 401 to an anonymous cross-origin probe without CORS or configuration state', async () => {
    const response = createMockResponse()

    await handler(request({ origin: 'https://attacker.example.test' }), response)

    expect(response.statusCode).toBe(401)
    expect(response.body).toEqual({ error: 'Unauthorized' })
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect(response.body).not.toHaveProperty('hasToken')
    expect(response.body).not.toHaveProperty('hasBaseUrl')
  })

  it('returns 403 to a valid dashboard principal because diagnostics are operator-scoped', async () => {
    const claim = signAuthClaim({ userId: 'xiaokui', role: 'admin' })
    const response = createMockResponse()

    await handler(request({ cookie: `pf_auth_claim=${encodeURIComponent(claim)}` }), response)

    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: 'Forbidden' })
  })

  it('accepts the exact internal token and returns only a liveness result', async () => {
    const response = createMockResponse()

    await handler(request({ authorization: `Bearer ${OPERATOR_TOKEN}` }), response)

    expect(response.statusCode).toBe(200)
    expect(response.body).toEqual({ ok: true })
    expect(response.body).not.toHaveProperty('hasToken')
    expect(response.body).not.toHaveProperty('hasBaseUrl')
  })

  it('returns 401 for an equal-length wrong internal token', async () => {
    const response = createMockResponse()

    await handler(
      request({ authorization: `Bearer ${'x'.repeat(OPERATOR_TOKEN.length)}` }),
      response
    )

    expect(response.statusCode).toBe(401)
    expect(response.body).toEqual({ error: 'Unauthorized' })
  })

  it('does not treat the cron-only secret as an infrastructure operator credential', async () => {
    delete process.env.BRIDGE_AUTH_TOKEN
    process.env.CRON_SECRET = 'debug-bridge-cron-only-secret'
    const response = createMockResponse()

    await handler(request({ authorization: 'Bearer debug-bridge-cron-only-secret' }), response)

    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: 'Forbidden' })
  })
})
