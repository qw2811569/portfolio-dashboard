// @ts-check

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { remoteRead } = vi.hoisted(() => ({ remoteRead: vi.fn() }))
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  gcsReadWithVersion: remoteRead,
}))

import handler, { _resetTelemetryRateLimiterForTest } from '../../api/telemetry.js'
import {
  createDiagnostic,
  createMockResponse,
  createTelemetryBody,
  createTelemetryRequest,
  useTelemetryTempDataDir,
} from './telemetry-test-helpers.js'

describe('api/telemetry CAS writes', () => {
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
    vi.unstubAllEnvs()
    remoteRead.mockReset()
    vi.restoreAllMocks()
  })

  it.each(['{', 'null'])(
    'hybrid-telemetry/stored-corrupt500 %s and malformedrequest400',
    async (raw) => {
      vi.stubEnv('STORAGE_PRIMARY_TELEMETRY', 'gcs')
      vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture-private')
      remoteRead.mockResolvedValue({ body: Buffer.from(raw), generation: '9' })
      const res = createMockResponse()
      await handler(
        createTelemetryRequest({ authorization: 'Bearer bridge-token-for-telemetry-tests' }),
        res
      )
      expect(res.statusCode).toBe(500)
      expect(res.body.error).toContain('remote body is corrupt')
      expect(remoteRead).toHaveBeenCalledTimes(1)
      const badRequest = createMockResponse()
      await handler(
        createTelemetryRequest({
          authorization: 'Bearer bridge-token-for-telemetry-tests',
          body: '{',
        }),
        badRequest
      )
      expect(badRequest.statusCode).toBe(400)
      expect(badRequest.body).toEqual({ error: 'invalid telemetry payload' })
      expect(remoteRead).toHaveBeenCalledTimes(1)
    }
  )

  it('stores every diagnostic in a concurrent POST burst', async () => {
    const count = 5
    const responses = Array.from({ length: count }, () => createMockResponse())

    await Promise.all(
      responses.map((res, index) =>
        handler(
          createTelemetryRequest({
            authorization: 'Bearer bridge-token-for-telemetry-tests',
            origin: 'https://dashboard.example.test',
            body: createTelemetryBody([createDiagnostic(`cas-${index}`)]),
          }),
          res
        )
      )
    )

    responses.forEach((res) => {
      expect(res.statusCode).toBe(200)
      expect(res.body).toMatchObject({ ok: true, accepted: 1 })
    })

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
    expect(readback.body.entries.map((entry) => entry.id).sort()).toEqual(
      Array.from({ length: count }, (_, index) => `cas-${index}`)
    )
  })
})
