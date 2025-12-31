// @ts-check

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import handler, { _resetTelemetryRateLimiterForTest } from '../../api/telemetry.js'
import {
  createDiagnostic,
  createMockResponse,
  createTelemetryBody,
  createTelemetryRequest,
  useTelemetryTempDataDir,
} from './telemetry-test-helpers.js'

describe('api/telemetry pipeline smoke', () => {
  let cleanupCwd = async () => {}

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.BRIDGE_AUTH_TOKEN = 'bridge-token-for-telemetry-tests'
    _resetTelemetryRateLimiterForTest()
    cleanupCwd = await useTelemetryTempDataDir()
  })

  afterEach(async () => {
    await cleanupCwd()
    delete process.env.BRIDGE_AUTH_TOKEN
    _resetTelemetryRateLimiterForTest()
    vi.restoreAllMocks()
  })

  it('posts a diagnostic, reads it back, rejects cross-origin, and rate-limits spam', async () => {
    const id = 'smoke-diagnostic-1'
    const post = createMockResponse()
    await handler(
      createTelemetryRequest({
        body: createTelemetryBody([createDiagnostic(id)]),
      }),
      post
    )

    expect(post.statusCode).toBe(200)
    expect(post.body).toMatchObject({
      ok: true,
      accepted: 1,
      stored: 1,
      attempts: 1,
    })

    const get = createMockResponse()
    await handler(
      createTelemetryRequest({
        method: 'GET',
        origin: '',
        body: undefined,
        authorization: 'Bearer bridge-token-for-telemetry-tests',
      }),
      get
    )
    expect(get.statusCode).toBe(200)
    expect(get.body.entries).toEqual([expect.objectContaining({ id })])

    const crossOrigin = createMockResponse()
    await handler(
      createTelemetryRequest({
        origin: 'https://attacker.example.test',
        body: createTelemetryBody([createDiagnostic('smoke-cross-origin')]),
        ip: '203.0.113.55',
      }),
      crossOrigin
    )
    expect(crossOrigin.statusCode).toBe(403)

    _resetTelemetryRateLimiterForTest()
    for (let index = 0; index < 10; index += 1) {
      const res = createMockResponse()
      await handler(
        createTelemetryRequest({
          body: createTelemetryBody([createDiagnostic(`smoke-rate-${index}`)]),
          ip: '203.0.113.77',
        }),
        res
      )
      expect(res.statusCode).toBe(200)
    }

    const limited = createMockResponse()
    await handler(
      createTelemetryRequest({
        body: createTelemetryBody([createDiagnostic('smoke-rate-limited')]),
        ip: '203.0.113.77',
      }),
      limited
    )
    expect(limited.statusCode).toBe(429)
    expect(limited.getHeader('Retry-After')).toBe('60')
  })
})
