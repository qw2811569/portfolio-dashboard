import { describe, expect, it, vi } from 'vitest'
import {
  countElapsedCalendarDays,
  markCronFailure,
  markCronOutcome,
  readLastSuccessMarker,
  writeLastSuccessMarker,
} from '../../src/lib/cronLastSuccess.js'

describe('src/lib/cronLastSuccess.js', () => {
  it('routes default public/private marker reads and writes through the GCS-aware adapter', async () => {
    vi.stubEnv('GCS_BUCKET_PUBLIC', 'jcv-test-public')
    vi.stubEnv('GCS_BUCKET_PRIVATE', 'jcv-test-private')
    vi.stubEnv('STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC', 'gcs')
    vi.stubEnv('STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE', 'gcs')
    vi.stubEnv('STORAGE_SHADOW_READ_OPS_LAST_SUCCESS', 'false')
    vi.stubEnv('STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS', 'false')

    const directBlobGet = vi.fn(async () => {
      throw new Error('direct Vercel Blob read must not run')
    })
    const directBlobPut = vi.fn(async () => {
      throw new Error('direct Vercel Blob write must not run')
    })
    const gcsBackend = {
      read: vi.fn(async (descriptor) => {
        const body = { job: descriptor.scope, lastSuccessAt: '2026-07-18T00:00:00.000Z' }
        return { body, rawBody: JSON.stringify(body) }
      }),
      write: vi.fn(async (descriptor) => ({ backend: 'gcs', key: descriptor.gcsKey })),
    }

    try {
      await expect(
        readLastSuccessMarker('collect-news', {
          access: 'public',
          token: 'legacy-blob-token',
          getImpl: directBlobGet,
          gcsBackend,
        })
      ).resolves.toMatchObject({ job: 'collect-news' })
      await expect(
        readLastSuccessMarker('compute-valuations', {
          access: 'private',
          token: 'legacy-blob-token',
          getImpl: directBlobGet,
          gcsBackend,
        })
      ).resolves.toMatchObject({ job: 'compute-valuations' })

      await writeLastSuccessMarker('collect-news', {
        access: 'public',
        token: 'legacy-blob-token',
        now: new Date('2026-07-18T00:00:00.000Z'),
        putImpl: directBlobPut,
        gcsBackend,
      })
      await writeLastSuccessMarker('compute-valuations', {
        access: 'private',
        token: 'legacy-blob-token',
        now: new Date('2026-07-18T00:00:00.000Z'),
        putImpl: directBlobPut,
        gcsBackend,
      })

      expect(gcsBackend.read).toHaveBeenCalledTimes(2)
      expect(gcsBackend.read.mock.calls.map(([descriptor]) => descriptor)).toEqual([
        expect.objectContaining({
          scope: 'collect-news',
          access: 'public',
          keyspace: 'ops.last_success_public',
          bucketName: 'jcv-test-public',
        }),
        expect.objectContaining({
          scope: 'compute-valuations',
          access: 'private',
          keyspace: 'ops.last_success_private',
          bucketName: 'jcv-test-private',
        }),
      ])
      expect(gcsBackend.write).toHaveBeenCalledTimes(2)
      expect(directBlobGet).not.toHaveBeenCalled()
      expect(directBlobPut).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('counts elapsed calendar days in Taipei market time', () => {
    expect(countElapsedCalendarDays('2026-04-20T19:10:00.000Z', '2026-04-22T03:10:00.000Z')).toBe(1)
  })

  it('writes a daily cadence marker using calendar-day lateness', async () => {
    const putImpl = vi.fn(async () => undefined)

    const payload = await writeLastSuccessMarker('daily-snapshot', {
      token: 'blob-token',
      now: new Date('2026-04-24T03:00:00+08:00'),
      expectedCadence: 'daily',
      maxDayGap: 1,
      previousMarker: {
        lastSuccessAt: '2026-04-22T03:00:00+08:00',
      },
      putImpl,
      access: 'private',
      logger: { warn: vi.fn() },
    })

    expect(payload).toMatchObject({
      job: 'daily-snapshot',
      expectedCadence: 'daily',
      lastAttemptStatus: 'success',
      lateness: {
        late: true,
        elapsedDays: 2,
      },
    })
    expect(putImpl).toHaveBeenCalledWith(
      'last-success-daily-snapshot.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
        access: 'private',
      })
    )
  })

  it('preserves the previous success timestamp when marking a failed attempt', async () => {
    const getImpl = vi.fn(async () => ({
      stream: new Response(
        JSON.stringify({
          job: 'daily-snapshot',
          lastSuccessAt: '2026-04-24T03:00:00.000+08:00',
        })
      ).body,
    }))
    const putImpl = vi.fn(async () => undefined)

    const payload = await markCronFailure('daily-snapshot', {
      token: 'blob-token',
      now: new Date('2026-04-25T03:00:00+08:00'),
      expectedCadence: 'daily',
      access: 'private',
      getImpl,
      putImpl,
      logger: { warn: vi.fn() },
      error: new Error('blob write failed'),
    })

    expect(payload).toMatchObject({
      job: 'daily-snapshot',
      lastSuccessAt: '2026-04-24T03:00:00.000+08:00',
      lastAttemptStatus: 'failed',
      error: 'blob write failed',
    })
    // Callers that don't classify get null reason (unchanged behavior).
    expect(payload.reason).toBeNull()
  })

  it('persists a structured reason from error.reason (chips honest-threshold policy)', async () => {
    // collect-chips attaches `error.reason` (e.g. 'fetch_failed_cap') so ops can
    // filter/alert on the failure class without parsing the human message.
    const putImpl = vi.fn(async () => undefined)
    const err = new Error('[collect-chips] cron degraded (fetch_failed_cap): 8/10 failed')
    // @ts-expect-error — test attaches the structured classifier
    err.reason = 'fetch_failed_cap'

    const payload = await markCronFailure('collect-chips', {
      token: 'blob-token',
      now: new Date('2026-06-13T22:00:00+08:00'),
      expectedCadence: 'weekday-daily',
      access: 'private',
      getImpl: vi.fn(async () => null),
      putImpl,
      logger: { warn: vi.fn() },
      error: err,
    })

    expect(payload).toMatchObject({
      job: 'collect-chips',
      lastAttemptStatus: 'failed',
      error: '[collect-chips] cron degraded (fetch_failed_cap): 8/10 failed',
      reason: 'fetch_failed_cap',
    })
  })

  // RC2 (2026-07-13): markCronOutcome is the freshness-honest wrapper cron handlers call so a run that
  // produced NO output (every upstream failed) marks failure instead of an unconditional stale-green
  // success. produced:true → advance lastSuccessAt; produced:false → preserve prior success + mark failed.
  it('markCronOutcome(produced:true) advances lastSuccessAt (success marker)', async () => {
    const putImpl = vi.fn(async () => undefined)

    const payload = await markCronOutcome('compute-valuations', {
      produced: true,
      token: 'blob-token',
      now: new Date('2026-07-13T14:00:00+08:00'),
      expectedCadence: 'weekday-daily',
      access: 'private',
      getImpl: vi.fn(async () => null),
      putImpl,
      logger: { warn: vi.fn() },
    })

    expect(payload).toMatchObject({
      job: 'compute-valuations',
      lastAttemptStatus: 'success',
    })
    expect(payload.lastSuccessAt).toBeTruthy()
    expect(putImpl).toHaveBeenCalledTimes(1)
  })

  it('markCronOutcome(produced:false) preserves prior success and marks the attempt failed', async () => {
    const getImpl = vi.fn(async () => ({
      stream: new Response(
        JSON.stringify({
          job: 'compute-valuations',
          lastSuccessAt: '2026-07-11T14:00:00.000+08:00',
        })
      ).body,
    }))
    const putImpl = vi.fn(async () => undefined)

    const payload = await markCronOutcome('compute-valuations', {
      produced: false,
      error: new Error('no valuation snapshot written (processed 12, all failed)'),
      token: 'blob-token',
      now: new Date('2026-07-13T14:00:00+08:00'),
      expectedCadence: 'weekday-daily',
      access: 'private',
      getImpl,
      putImpl,
      logger: { warn: vi.fn() },
    })

    expect(payload).toMatchObject({
      job: 'compute-valuations',
      // prior success timestamp NOT advanced — freshness staleness stays visible
      lastSuccessAt: '2026-07-11T14:00:00.000+08:00',
      lastAttemptStatus: 'failed',
      error: 'no valuation snapshot written (processed 12, all failed)',
    })
  })

  // RC2 (2026-07-13): a PUBLIC-scope marker (collect-news / collect-daily-events) is world-readable, so a
  // failure must NOT persist the raw error.message — it can carry a GCS bucket/key or internal endpoint.
  it('REDACTS the raw error message on a PUBLIC-scope failure marker (collect-news)', async () => {
    const putImpl = vi.fn(async () => undefined)
    const leakyError = new Error(
      'blobPut failed: gs://jcv-private-bucket-xyz/last-success-collect-news.json 403 (token sk-leak)'
    )
    leakyError.reason = 'blob_write_failed'

    const payload = await markCronFailure('collect-news', {
      token: 'blob-token',
      now: new Date('2026-07-13T22:00:00+08:00'),
      expectedCadence: 'weekday-daily',
      readLastSuccessImpl: vi.fn(async () => null),
      putImpl,
      logger: { warn: vi.fn() },
      error: leakyError,
    })

    // Persisted PUBLIC marker drops BOTH the raw message AND the reason (a slug allowlist can't tell a
    // classifier from a slug-shaped secret, so nothing caller-supplied is persisted to a world-readable marker).
    expect(payload).toMatchObject({
      job: 'collect-news',
      lastAttemptStatus: 'failed',
      error: 'cron run failed (see server logs)',
      reason: null,
    })
    expect(payload.error).not.toContain('jcv-private-bucket')
    expect(payload.error).not.toContain('sk-leak')
    // And what actually got written to the (public) blob must not carry the raw message either.
    const writtenBody = putImpl.mock.calls.at(-1)?.[1]
    expect(String(writtenBody)).not.toContain('jcv-private-bucket')
    expect(String(writtenBody)).not.toContain('sk-leak')
  })

  it('DROPS a non-slug (token-bearing / object) reason on a PUBLIC-scope failure marker', async () => {
    const putImpl = vi.fn(async () => undefined)
    // A caller-attached reason that is itself sensitive (a URL/token, or a non-string object) must NOT reach
    // the world-readable public marker — only a bounded classifier slug is allowed through.
    const leakyReasonError = new Error('write failed')
    leakyReasonError.reason = 'gs://jcv-private-bucket/last-success.json?token=sk-secret-123'

    const payload = await markCronFailure('collect-daily-events', {
      token: 'blob-token',
      now: new Date('2026-07-13T22:00:00+08:00'),
      expectedCadence: 'weekday-daily',
      readLastSuccessImpl: vi.fn(async () => null),
      putImpl,
      logger: { warn: vi.fn() },
      error: leakyReasonError,
    })

    expect(payload.reason).toBeNull()
    const writtenBody = String(putImpl.mock.calls.at(-1)?.[1] || '')
    expect(writtenBody).not.toContain('jcv-private-bucket')
    expect(writtenBody).not.toContain('sk-secret')

    // A SLUG-SHAPED secret (matches [a-z0-9_], would pass a naive slug allowlist) is also dropped.
    const slugSecretError = new Error('x')
    slugSecretError.reason = 'sk_secret_123'
    const payload3 = await markCronFailure('collect-news', {
      token: 'blob-token',
      now: new Date('2026-07-13T22:00:00+08:00'),
      readLastSuccessImpl: vi.fn(async () => null),
      putImpl: vi.fn(async () => undefined),
      logger: { warn: vi.fn() },
      error: slugSecretError,
    })
    expect(payload3.reason).toBeNull()

    // Object reason likewise dropped (would otherwise serialize into the public blob).
    const objReasonError = new Error('x')
    objReasonError.reason = { bucket: 'gs://secret', token: 'sk-abc' }
    const payload2 = await markCronFailure('collect-daily-events', {
      token: 'blob-token',
      now: new Date('2026-07-13T22:00:00+08:00'),
      readLastSuccessImpl: vi.fn(async () => null),
      putImpl: vi.fn(async () => undefined),
      logger: { warn: vi.fn() },
      error: objReasonError,
    })
    expect(payload2.reason).toBeNull()
  })

  it('keeps the raw error message on a PRIVATE-scope failure marker (compute-valuations)', async () => {
    const payload = await markCronFailure('compute-valuations', {
      token: 'blob-token',
      now: new Date('2026-07-13T22:00:00+08:00'),
      access: 'private',
      getImpl: vi.fn(async () => null),
      putImpl: vi.fn(async () => undefined),
      logger: { warn: vi.fn() },
      error: new Error('adapter down (processed 12, all failed)'),
    })

    // Private markers are not world-readable — the raw message is preserved for debugging (unchanged behavior).
    expect(payload.error).toBe('adapter down (processed 12, all failed)')
  })
})
