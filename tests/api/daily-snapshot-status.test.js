import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'

const { get, head, list, put } = vi.hoisted(() => ({
  get: vi.fn(),
  head: vi.fn(),
  list: vi.fn(),
  put: vi.fn(),
}))

vi.mock('@vercel/blob', () => ({
  get,
  head,
  list,
  put,
}))

const OPERATOR_TOKEN = 'daily-snapshot-status-operator-token'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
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
    end() {},
  }
}

function operatorRequest(extraHeaders = {}) {
  return {
    method: 'GET',
    headers: {
      host: '127.0.0.1:3000',
      authorization: `Bearer ${OPERATOR_TOKEN}`,
      ...extraHeaders,
    },
  }
}

describe('api/daily-snapshot-status', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-24T16:00:00.000Z'))
    vi.clearAllMocks()
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    // B2a #4: operator gate requires a configured internal token. Set it once for all happy-path tests.
    process.env.BRIDGE_AUTH_TOKEN = OPERATOR_TOKEN
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
  })

  it('returns stale when the last success is older than 36 hours', async () => {
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-22T00:00:00.000Z',
          lastAttemptAt: '2026-04-22T00:00:00.000Z',
          lastAttemptStatus: 'success',
        })
      ).body,
    })

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler(operatorRequest(), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      stale: true,
      badgeStatus: 'stale',
    })
  })

  it('prioritizes failed when the last attempt failed after the last success', async () => {
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-24T03:00:00.000Z',
          lastAttemptAt: '2026-04-24T04:00:00.000Z',
          lastAttemptStatus: 'failed',
        })
      ).body,
    })

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler(operatorRequest(), res)

    expect(res.payload).toMatchObject({
      stale: true,
      badgeStatus: 'failed',
      lastAttemptStatus: 'failed',
    })
  })

  it('returns 500 when the marker backend is unavailable', async () => {
    get.mockRejectedValue(new Error('blob down'))

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler(operatorRequest(), res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toMatchObject({
      ok: false,
      code: 'STORAGE_OUTAGE',
    })
  })

  // B2a #4 (tooth): operator gate must reject anonymous + dashboard-claim callers — cron health is
  // operator-scoped, not portfolio-scoped. Status split: 401 (no claim) vs 403 (valid claim, not operator).
  it('SECURITY: rejects anonymous GET with 401 and does not leak cron health', async () => {
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-24T15:00:00.000Z',
          lastAttemptAt: '2026-04-24T15:00:00.000Z',
          lastAttemptStatus: 'success',
        })
      ).body,
    })
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler({ method: 'GET', headers: { host: '127.0.0.1:3000' } }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
  })

  it('SECURITY: rejects a valid signed dashboard claim (non-operator) with 403', async () => {
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-24T15:00:00.000Z',
          lastAttemptAt: '2026-04-24T15:00:00.000Z',
          lastAttemptStatus: 'success',
        })
      ).body,
    })
    process.env.PORTFOLIO_AUTH_SECRET = 'daily-snapshot-test-secret'
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
    const dashboardClaim = signAuthClaim({ userId: 'xiaokui', role: 'user' })

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        headers: {
          host: '127.0.0.1:3000',
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
      },
      res
    )

    expect(res.statusCode).toBe(403)
    expect(res.payload).toEqual({ error: 'Forbidden' })
    delete process.env.PORTFOLIO_AUTH_SECRET
  })

  it('SECURITY: rejects an equal-length wrong bearer token with 401', async () => {
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-24T15:00:00.000Z',
          lastAttemptAt: '2026-04-24T15:00:00.000Z',
          lastAttemptStatus: 'success',
        })
      ).body,
    })

    const { default: handler } = await import('../../api/daily-snapshot-status.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        headers: {
          host: '127.0.0.1:3000',
          authorization: `Bearer ${'x'.repeat(OPERATOR_TOKEN.length)}`,
        },
      },
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
  })
})

describe('extractPortfolioStateFromBackup', () => {
  it('returns source="local-storage-backup" when backup payload has no source field', async () => {
    const { extractPortfolioStateFromBackup } = await import('../../api/_lib/daily-snapshot.js')

    const result = extractPortfolioStateFromBackup({
      storage: {
        'pf-portfolios-v1': [{ id: 'me' }],
      },
    })

    expect(result.source).toBe('local-storage-backup')
  })

  it('passes through the backup payload source verbatim when present', async () => {
    const { extractPortfolioStateFromBackup } = await import('../../api/_lib/daily-snapshot.js')

    const result = extractPortfolioStateFromBackup({
      source: 'server-synthesized',
      storage: {
        'pf-portfolios-v1': [{ id: 'me' }],
      },
    })

    expect(result.source).toBe('server-synthesized')
  })
})
