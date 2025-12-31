// B2a QA (Codex-as-Qwen §2 residual): persisted regression test for the getSignedBlobSecret() production
// guard. Without this, reverting the `!isProductionServerRuntime()` guard would leave the existing
// signed-url suite green — this file fails if the public VITEST fallback secret ever becomes selectable
// in production again.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getSignedBlobSecret } from '../../api/_lib/signed-url.js'

const ORIGINAL_ENV = { ...process.env }
const BLOB_TOKEN_KEYS = [
  'BLOB_SIGNING_SECRET',
  'BLOB_READ_WRITE_TOKEN',
  'PUB_BLOB_TELEMETRY_TOKEN',
  'PUB_BLOB_READ_WRITE_TOKEN',
]

function clearBlobTokens() {
  for (const key of BLOB_TOKEN_KEYS) delete process.env[key]
}

describe('api/_lib/signed-url · getSignedBlobSecret production guard', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    delete process.env.NODE_ENV
    delete process.env.VERCEL
    delete process.env.APP_ENV
    delete process.env.VERCEL_ENV
    clearBlobTokens()
    process.env.VITEST = '1'
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it.each([
    ['NODE_ENV', 'production'],
    ['VERCEL', '1'],
    ['APP_ENV', 'production'],
    ['VERCEL_ENV', 'production'],
  ])(
    'throws (fail-closed) instead of returning the public VITEST secret when %s marks production',
    (signal, value) => {
      process.env[signal] = value
      expect(() => getSignedBlobSecret()).toThrow('signed blob secret not configured')
    }
  )

  it('returns the fixed VITEST secret only outside production (dev/test convenience)', () => {
    // No production signal + VITEST + no configured blob token → the test fallback is allowed.
    expect(getSignedBlobSecret()).toBe('vitest-signed-blob-secret')
  })

  it('always prefers a real configured blob token over any fallback, even in production', () => {
    process.env.NODE_ENV = 'production'
    process.env.BLOB_READ_WRITE_TOKEN = 'real-blob-token'
    expect(getSignedBlobSecret()).toBe('real-blob-token')
  })
})
