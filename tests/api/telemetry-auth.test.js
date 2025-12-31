// @ts-check

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import handler, { _resetTelemetryRateLimiterForTest } from '../../api/telemetry.js'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'
import { normalizeRecentClientErrorsPayload } from '../../agent-bridge-standalone/server/dashboard-snapshot.mjs'
import {
  createDiagnostic,
  createMockResponse,
  createTelemetryBody,
  createTelemetryRequest,
  useTelemetryTempDataDir,
} from './telemetry-test-helpers.js'

const ORIGINAL_ENV = {
  BRIDGE_AUTH_TOKEN: process.env.BRIDGE_AUTH_TOKEN,
  BRIDGE_INTERNAL_TOKEN: process.env.BRIDGE_INTERNAL_TOKEN,
  CRON_SECRET: process.env.CRON_SECRET,
  BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  PUB_BLOB_READ_WRITE_TOKEN: process.env.PUB_BLOB_READ_WRITE_TOKEN,
  PUB_BLOB_TELEMETRY_TOKEN: process.env.PUB_BLOB_TELEMETRY_TOKEN,
  PORTFOLIO_AUTH_SECRET: process.env.PORTFOLIO_AUTH_SECRET,
}

describe('api/telemetry auth gates', () => {
  let cleanupCwd = async () => {}

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.BRIDGE_AUTH_TOKEN = 'bridge-token-for-telemetry-tests'
    process.env.PORTFOLIO_AUTH_SECRET = 'telemetry-dashboard-cookie-secret'
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    delete process.env.PUB_BLOB_TELEMETRY_TOKEN
    _resetTelemetryRateLimiterForTest()
    cleanupCwd = await useTelemetryTempDataDir()
  })

  afterEach(async () => {
    await cleanupCwd()
    _resetTelemetryRateLimiterForTest()
    vi.restoreAllMocks()
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      if (value == null) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('accepts anonymous same-origin POSTs', async () => {
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        body: createTelemetryBody([createDiagnostic('anon-same-origin')]),
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      ok: true,
      accepted: 1,
      stored: 1,
      attempts: 1,
    })
  })

  it('rejects anonymous cross-origin POSTs', async () => {
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        origin: 'https://evil.example.test',
        body: createTelemetryBody([createDiagnostic('cross-origin')]),
      }),
      res
    )

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: 'cross-origin telemetry rejected' })
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('ip=203.0.113.10'))
  })

  it('rejects anonymous POSTs over ten entries', async () => {
    const res = createMockResponse()
    const entries = Array.from({ length: 11 }, (_, index) => createDiagnostic(`too-many-${index}`))

    await handler(createTelemetryRequest({ body: createTelemetryBody(entries) }), res)

    expect(res.statusCode).toBe(413)
    expect(res.body).toEqual({ error: 'too many telemetry entries' })
  })

  it('rate-limits the eleventh anonymous POST from the same IP in one minute', async () => {
    for (let index = 0; index < 10; index += 1) {
      const res = createMockResponse()
      await handler(
        createTelemetryRequest({
          body: createTelemetryBody([createDiagnostic(`rate-ok-${index}`)]),
        }),
        res
      )
      expect(res.statusCode).toBe(200)
    }

    const limited = createMockResponse()
    await handler(
      createTelemetryRequest({
        body: createTelemetryBody([createDiagnostic('rate-limited')]),
      }),
      limited
    )

    expect(limited.statusCode).toBe(429)
    expect(limited.getHeader('Retry-After')).toBe('60')
    expect(limited.body).toMatchObject({
      error: 'too many telemetry requests',
      retryAfterSeconds: 60,
    })
  })

  it('lets bearer bridge auth bypass anonymous restrictions', async () => {
    const res = createMockResponse()
    const entries = Array.from({ length: 12 }, (_, index) => createDiagnostic(`bearer-${index}`))

    await handler(
      createTelemetryRequest({
        origin: 'https://evil.example.test',
        authorization: 'Bearer bridge-token-for-telemetry-tests',
        body: createTelemetryBody(entries),
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      ok: true,
      accepted: 12,
      stored: 12,
    })
  })

  it('requires auth for GET reads', async () => {
    const anonymous = createMockResponse()
    await handler(createTelemetryRequest({ method: 'GET', origin: '', body: undefined }), anonymous)
    expect(anonymous.statusCode).toBe(401)

    const authorized = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      authorized
    )
    expect(authorized.statusCode).toBe(200)
    expect(authorized.body).toMatchObject({
      entries: [],
      degraded: false,
      storage: {
        degraded: false,
      },
    })
  })

  it('allows only bridge operators to read global telemetry', async () => {
    const diagnostic = createDiagnostic('global-client-diagnostic')
    const post = createMockResponse()
    await handler(
      createTelemetryRequest({
        body: createTelemetryBody([diagnostic]),
      }),
      post
    )
    expect(post.statusCode).toBe(200)

    const dashboardClaim = signAuthClaim({ userId: 'xiaokui', role: 'user' })
    const dashboardUser = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
      }),
      dashboardUser
    )
    expect(dashboardUser.statusCode).toBe(403)
    expect(dashboardUser.body).toEqual({ error: 'Forbidden' })

    const operator = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      operator
    )
    expect(operator.statusCode).toBe(200)
    expect(operator.body.entries).toEqual([expect.objectContaining({ id: diagnostic.id })])
  })

  it('rejects an admin-role dashboard cookie GET too (operator = bridge token, not admin role)', async () => {
    const adminClaim = signAuthClaim({ userId: 'xiaokui', role: 'admin' })
    const res = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        headers: { cookie: `pf_auth_claim=${encodeURIComponent(adminClaim)}` },
      }),
      res
    )
    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: 'Forbidden' })
  })

  it('accepts BRIDGE_AUTH_TOKEN as operator even when a different BRIDGE_INTERNAL_TOKEN is set (dual-token)', async () => {
    // Regression for the dual-token coupling: the raw `=== getInternalApiAuthToken()` compare only accepted
    // BRIDGE_INTERNAL_TOKEN when both were set, 401ing the ops consumer that sends BRIDGE_AUTH_TOKEN.
    process.env.BRIDGE_INTERNAL_TOKEN = 'internal-token-distinct-from-auth'
    const res = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests', // BRIDGE_AUTH_TOKEN
      }),
      res
    )
    expect(res.statusCode).toBe(200)
  })

  it('does not let a cron-only token read global telemetry', async () => {
    process.env.CRON_SECRET = 'cron-only-telemetry-secret'
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer cron-only-telemetry-secret',
      }),
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({ error: 'Unauthorized' })
  })

  it('preserves legacy pre-tenancy rows when the first tenant-stamped entry is written', async () => {
    await cleanupCwd()
    const legacyRows = Array.from({ length: 75 }, (_, index) =>
      createDiagnostic(
        `legacy-${index}`,
        `2026-06-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`
      )
    )
    cleanupCwd = await useTelemetryTempDataDir(legacyRows)
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        authorization: 'Bearer bridge-token-for-telemetry-tests',
        body: createTelemetryBody([
          createDiagnostic('first-tenant-row', '2026-06-02T00:00:00.000Z'),
        ]),
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ accepted: 1, stored: 76 })
  })

  it('applies the same cross-origin boundary to signed dashboard POSTs', async () => {
    const dashboardClaim = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        origin: 'https://attacker.example.test',
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
        body: createTelemetryBody([createDiagnostic('signed-cross-origin')]),
      }),
      res
    )

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: 'cross-origin telemetry rejected' })
  })

  it('caps signed dashboard POST bodies instead of treating authentication as unlimited', async () => {
    const dashboardClaim = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const diagnostic = createDiagnostic('signed-body-too-large')
    diagnostic.context = { padding: 'x'.repeat(60 * 1024) }
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
        body: createTelemetryBody([diagnostic]),
      }),
      res
    )

    expect(res.statusCode).toBe(413)
    expect(res.body).toEqual({ error: 'request body too large' })
  })

  it('caps signed dashboard POST entry counts at ten', async () => {
    const dashboardClaim = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const entries = Array.from({ length: 11 }, (_, index) =>
      createDiagnostic(`signed-too-many-${index}`)
    )
    const res = createMockResponse()

    await handler(
      createTelemetryRequest({
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
        body: createTelemetryBody(entries),
      }),
      res
    )

    expect(res.statusCode).toBe(413)
    expect(res.body).toEqual({ error: 'too many telemetry entries' })
  })

  it('rate-limits a signed principal across rotating IP addresses', async () => {
    const dashboardClaim = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const cookie = `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`

    for (let index = 0; index < 10; index += 1) {
      const res = createMockResponse()
      await handler(
        createTelemetryRequest({
          ip: `203.0.113.${index + 1}`,
          headers: { cookie },
          body: createTelemetryBody([createDiagnostic(`signed-rate-${index}`)]),
        }),
        res
      )
      expect(res.statusCode).toBe(200)
    }

    const limited = createMockResponse()
    await handler(
      createTelemetryRequest({
        ip: '203.0.113.250',
        headers: { cookie },
        body: createTelemetryBody([createDiagnostic('signed-rate-limited')]),
      }),
      limited
    )

    expect(limited.statusCode).toBe(429)
    expect(limited.getHeader('Retry-After')).toBe('60')
    expect(limited.body).toMatchObject({
      error: 'too many telemetry requests',
      retryAfterSeconds: 60,
    })
  })

  it('rejects malformed diagnostic schema with 400 and stores nothing', async () => {
    const dashboardClaim = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const malformed = createDiagnostic('missing-error-message')
    delete malformed.error.message
    const post = createMockResponse()

    await handler(
      createTelemetryRequest({
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(dashboardClaim)}`,
        },
        body: createTelemetryBody([malformed]),
      }),
      post
    )

    expect(post.statusCode).toBe(400)
    expect(post.body).toEqual({ error: 'invalid telemetry payload' })

    const readback = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      readback
    )
    expect(readback.statusCode).toBe(200)
    expect(readback.body.entries).toEqual([])
  })

  it('server-stamps separate tenants, ignores spoofed tenant ids, and never exposes B to A', async () => {
    const claimA = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const claimB = signAuthClaim({ userId: 'principal-b', role: 'user' })
    const diagnosticA = {
      ...createDiagnostic('shared-client-id'),
      tenantId: 'user:principal-b',
    }
    const diagnosticB = {
      ...createDiagnostic('shared-client-id', '2026-06-01T00:00:01.000Z'),
      tenantId: 'user:principal-a',
    }

    for (const [claim, diagnostic] of [
      [claimA, diagnosticA],
      [claimB, diagnosticB],
    ]) {
      const post = createMockResponse()
      await handler(
        createTelemetryRequest({
          headers: {
            cookie: `pf_auth_claim=${encodeURIComponent(claim)}`,
          },
          body: createTelemetryBody([diagnostic]),
        }),
        post
      )
      expect(post.statusCode).toBe(200)
      expect(post.body).toMatchObject({ ok: true, accepted: 1 })
    }

    const principalARead = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        headers: {
          cookie: `pf_auth_claim=${encodeURIComponent(claimA)}`,
        },
      }),
      principalARead
    )
    expect(principalARead.statusCode).toBe(403)
    expect(principalARead.body).toEqual({ error: 'Forbidden' })
    expect(JSON.stringify(principalARead.body)).not.toContain('principal-b')
    expect(JSON.stringify(principalARead.body)).not.toContain(diagnosticB.error.stack)

    const operatorRead = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      operatorRead
    )
    expect(operatorRead.statusCode).toBe(200)
    expect(operatorRead.body.entries).toHaveLength(2)
    expect(operatorRead.body.entries.map((entry) => entry.tenantId).sort()).toEqual([
      'user:principal-a',
      'user:principal-b',
    ])
  })

  it('rejects future event timestamps so one tenant cannot starve the operator feed', async () => {
    const claimA = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const future = createDiagnostic('future-starvation', '2099-01-01T00:00:00.000Z')
    const rejected = createMockResponse()

    await handler(
      createTelemetryRequest({
        headers: { cookie: `pf_auth_claim=${encodeURIComponent(claimA)}` },
        body: createTelemetryBody([future]),
      }),
      rejected
    )

    expect(rejected.statusCode).toBe(400)
    expect(rejected.body).toEqual({ error: 'invalid telemetry payload' })

    const operatorRead = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      operatorRead
    )
    expect(operatorRead.statusCode).toBe(200)
    expect(operatorRead.body.entries).toEqual([])
  })

  it('ignores client-spoofed ingestion times and keeps a later tenant visible', async () => {
    const claimA = signAuthClaim({ userId: 'principal-a', role: 'user' })
    const claimB = signAuthClaim({ userId: 'principal-b', role: 'user' })
    const allowedFutureEventTime = new Date(Date.now() + 4 * 60 * 1000).toISOString()

    for (let batch = 0; batch < 5; batch += 1) {
      const entries = Array.from({ length: 10 }, (_, index) => ({
        ...createDiagnostic(`a-${batch}-${index}`, allowedFutureEventTime),
        receivedAt: '2099-01-01T00:00:00.000Z',
      }))
      const post = createMockResponse()
      await handler(
        createTelemetryRequest({
          headers: { cookie: `pf_auth_claim=${encodeURIComponent(claimA)}` },
          body: createTelemetryBody(entries),
        }),
        post
      )
      expect(post.statusCode).toBe(200)
    }

    const diagnosticB = createDiagnostic('principal-b-current', new Date().toISOString())
    const postB = createMockResponse()
    await handler(
      createTelemetryRequest({
        headers: { cookie: `pf_auth_claim=${encodeURIComponent(claimB)}` },
        body: createTelemetryBody([diagnosticB]),
      }),
      postB
    )
    expect(postB.statusCode).toBe(200)

    const operatorRead = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      operatorRead
    )

    expect(operatorRead.statusCode).toBe(200)
    expect(operatorRead.body.entries).toHaveLength(50)
    expect(operatorRead.body.entries.some((entry) => entry.id === diagnosticB.id)).toBe(true)
    expect(
      operatorRead.body.entries.some((entry) => entry.receivedAt === '2099-01-01T00:00:00.000Z')
    ).toBe(false)

    const bridgeRecent = normalizeRecentClientErrorsPayload(operatorRead.body)
    expect(bridgeRecent).toHaveLength(20)
    expect(bridgeRecent.some((entry) => entry.id === diagnosticB.id)).toBe(true)
  })
})
