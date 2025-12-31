import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ORIGINAL_ENV = {
  APP_ORIGIN: process.env.APP_ORIGIN,
  INTERNAL_API_ORIGIN: process.env.INTERNAL_API_ORIGIN,
  VERCEL_URL: process.env.VERCEL_URL,
  BLOB_SIGNING_SECRET: process.env.BLOB_SIGNING_SECRET,
  BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  PUB_BLOB_TELEMETRY_TOKEN: process.env.PUB_BLOB_TELEMETRY_TOKEN,
  PUB_BLOB_READ_WRITE_TOKEN: process.env.PUB_BLOB_READ_WRITE_TOKEN,
  BRIDGE_AUTH_TOKEN: process.env.BRIDGE_AUTH_TOKEN,
  BRIDGE_INTERNAL_TOKEN: process.env.BRIDGE_INTERNAL_TOKEN,
  CRON_SECRET: process.env.CRON_SECRET,
  VITEST: process.env.VITEST,
}

describe('api/_lib/signed-url', () => {
  beforeEach(() => {
    delete process.env.APP_ORIGIN
    delete process.env.INTERNAL_API_ORIGIN
    delete process.env.VERCEL_URL
    delete process.env.BLOB_SIGNING_SECRET
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.PUB_BLOB_TELEMETRY_TOKEN
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.CRON_SECRET
    delete process.env.VITEST
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      if (value == null) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('SECURITY: uses the configured APP_ORIGIN and IGNORES the request Host (no Host-derived origin)', async () => {
    process.env.APP_ORIGIN = 'https://app.example.com'
    process.env.VERCEL_URL = 'legacy.example.com'
    process.env.BLOB_SIGNING_SECRET = 'signed-secret'

    const { createSignedBlobReadUrl, resolveSignedBlobOrigin } =
      await import('../../api/_lib/signed-url.js')

    // A spoofed/attacker Host must NOT override the configured origin — a Host-derived origin would let
    // an attacker capture a valid signed-blob URL (and, for internal self-calls, the internal bearer
    // token) pointed at an attacker-controlled host (SSRF / token exfil).
    expect(
      resolveSignedBlobOrigin({
        headers: { host: 'preview.example.com' },
      })
    ).toBe('https://app.example.com')

    const signedUrl = createSignedBlobReadUrl('reports/demo.json', {
      expiresAt: Date.now() + 60_000,
    })

    expect(new URL(signedUrl).origin).toBe('https://app.example.com')
  })

  it('SECURITY: with no configured origin, a spoofed Host is ignored and origin falls to a safe loopback (server port only)', async () => {
    // beforeEach already cleared APP_ORIGIN / INTERNAL_API_ORIGIN / VERCEL_URL.
    const { resolveInternalApiOrigin, resolveSignedBlobOrigin } =
      await import('../../api/_lib/signed-url.js')

    const attackerReq = {
      headers: { host: 'attacker.example.com', 'x-forwarded-host': 'attacker.example.com' },
      socket: { localPort: 3002 },
    }
    // The internal self-call origin carries the internal bearer token — it MUST be loopback, never the host.
    expect(resolveInternalApiOrigin(attackerReq)).toBe('http://127.0.0.1:3002')
    expect(resolveSignedBlobOrigin(attackerReq)).toBe('http://127.0.0.1:3002')
    // Port comes from the server-controlled listening socket, not any client-supplied value.
    expect(resolveInternalApiOrigin({ ...attackerReq, socket: { localPort: 3000 } })).toBe(
      'http://127.0.0.1:3000'
    )
  })

  it('falls back to legacy VERCEL_URL when APP_ORIGIN is missing', async () => {
    process.env.VERCEL_URL = 'legacy.example.com'
    process.env.BLOB_SIGNING_SECRET = 'signed-secret'

    const { createSignedBlobReadUrl, resolveSignedBlobOrigin } =
      await import('../../api/_lib/signed-url.js')

    expect(resolveSignedBlobOrigin()).toBe('https://legacy.example.com')

    const signedUrl = createSignedBlobReadUrl('reports/demo.json', {
      expiresAt: Date.now() + 60_000,
    })

    expect(new URL(signedUrl).origin).toBe('https://legacy.example.com')
  })

  it('prefers INTERNAL_API_ORIGIN, ignores request Host, and does NOT route the internal token via public APP_ORIGIN', async () => {
    process.env.APP_ORIGIN = 'https://app.example.com'
    process.env.INTERNAL_API_ORIGIN = 'http://127.0.0.1:3002'

    const { resolveInternalApiOrigin } = await import('../../api/_lib/signed-url.js')

    // Explicit internal origin wins; a spoofed public Host is ignored.
    expect(
      resolveInternalApiOrigin({
        headers: {
          host: 'public.example.com',
          'x-forwarded-proto': 'https',
        },
      })
    ).toBe('http://127.0.0.1:3002')

    // SECURITY: with INTERNAL_API_ORIGIN unset, the token-bearing internal origin must NOT fall back to
    // the generic public APP_ORIGIN — it falls to a safe loopback so the internal token never traverses
    // the public origin.
    delete process.env.INTERNAL_API_ORIGIN
    expect(resolveInternalApiOrigin({ socket: { localPort: 3002 } })).toBe('http://127.0.0.1:3002')
  })

  it('falls back from BLOB_SIGNING_SECRET to Blob tokens only', async () => {
    process.env.CRON_SECRET = 'cron-secret'
    process.env.BRIDGE_AUTH_TOKEN = 'bridge-auth-token'
    process.env.BRIDGE_INTERNAL_TOKEN = 'bridge-internal-token'
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'

    const { getSignedBlobSecret } = await import('../../api/_lib/signed-url.js')

    expect(getSignedBlobSecret()).toBe('blob-token')

    delete process.env.BLOB_READ_WRITE_TOKEN
    expect(() => getSignedBlobSecret()).toThrow('signed blob secret not configured')

    process.env.BLOB_SIGNING_SECRET = 'signed-secret'
    expect(getSignedBlobSecret()).toBe('signed-secret')
  })
})
