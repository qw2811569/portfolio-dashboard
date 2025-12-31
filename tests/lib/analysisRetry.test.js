// @ts-check
import { describe, expect, it } from 'vitest'
import {
  MAX_AUTO_RETRY_COUNT,
  RETRY_BACKOFF_MS,
  clampRetryCount,
  isRetryEligible,
  resolveNextRetryAt,
  resolveRetryBackoffMs,
} from '../../src/lib/analysisRetry.js'

describe('clampRetryCount', () => {
  it('floors fractional inputs and clamps negatives to zero', () => {
    expect(clampRetryCount(-1)).toBe(0)
    expect(clampRetryCount(0)).toBe(0)
    expect(clampRetryCount(1.7)).toBe(1)
  })

  it('caps at MAX_AUTO_RETRY_COUNT', () => {
    expect(clampRetryCount(MAX_AUTO_RETRY_COUNT)).toBe(MAX_AUTO_RETRY_COUNT)
    expect(clampRetryCount(MAX_AUTO_RETRY_COUNT + 5)).toBe(MAX_AUTO_RETRY_COUNT)
  })

  it('returns 0 for non-numeric inputs', () => {
    expect(clampRetryCount(undefined)).toBe(0)
    expect(clampRetryCount('abc')).toBe(0)
    expect(clampRetryCount(null)).toBe(0)
  })
})

describe('resolveRetryBackoffMs', () => {
  it('exposes the expected backoff schedule', () => {
    expect(RETRY_BACKOFF_MS).toEqual([5 * 60_000, 20 * 60_000, 60 * 60_000])
    expect(resolveRetryBackoffMs(0)).toBe(5 * 60_000)
    expect(resolveRetryBackoffMs(1)).toBe(20 * 60_000)
    expect(resolveRetryBackoffMs(2)).toBe(60 * 60_000)
  })

  it('returns null when retries are exhausted', () => {
    expect(resolveRetryBackoffMs(MAX_AUTO_RETRY_COUNT)).toBeNull()
    expect(resolveRetryBackoffMs(MAX_AUTO_RETRY_COUNT + 1)).toBeNull()
  })
})

describe('resolveNextRetryAt', () => {
  it('adds backoff onto lastRetryAt when provided', () => {
    expect(resolveNextRetryAt({ retryCount: 0, lastRetryAt: 1_000, now: 9_000 })).toBe(
      1_000 + 5 * 60_000
    )
  })

  it('falls back to now when lastRetryAt is missing', () => {
    expect(resolveNextRetryAt({ retryCount: 1, now: 50_000 })).toBe(50_000 + 20 * 60_000)
  })

  it('returns null when retries are exhausted', () => {
    expect(
      resolveNextRetryAt({ retryCount: MAX_AUTO_RETRY_COUNT, lastRetryAt: 0, now: 0 })
    ).toBeNull()
  })
})

describe('isRetryEligible', () => {
  const baseFailedReport = {
    analysisStatus: 'failed',
    retryCount: 0,
    lastRetryAt: null,
    retryable: true,
  }

  it('returns true once first backoff elapses after the failure', () => {
    const failureAt = 100_000
    const now = failureAt + 5 * 60_000 + 1
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, lastRetryAt: failureAt },
        now,
      })
    ).toBe(true)
  })

  it('returns false right after the failure before backoff elapses', () => {
    const failureAt = 100_000
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, lastRetryAt: failureAt },
        now: failureAt + 30_000,
      })
    ).toBe(false)
  })

  it('returns false before backoff elapsed', () => {
    const now = 1_000_000
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, retryCount: 1, lastRetryAt: now - 60_000 },
        now,
      })
    ).toBe(false)
  })

  it('returns false when retries are exhausted', () => {
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, retryCount: MAX_AUTO_RETRY_COUNT, lastRetryAt: 0 },
        now: Number.MAX_SAFE_INTEGER,
      })
    ).toBe(false)
  })

  it('returns false when retryable is explicitly disabled', () => {
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, retryable: false },
        now: Number.MAX_SAFE_INTEGER,
      })
    ).toBe(false)
  })

  it('returns false when analysisStatus is not failed', () => {
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, analysisStatus: 'succeeded' },
        now: Number.MAX_SAFE_INTEGER,
      })
    ).toBe(false)
    expect(
      isRetryEligible({
        report: { ...baseFailedReport, analysisStatus: 'partial' },
        now: Number.MAX_SAFE_INTEGER,
      })
    ).toBe(false)
  })

  it('returns false for non-object inputs', () => {
    expect(isRetryEligible({ report: null, now: 0 })).toBe(false)
    expect(isRetryEligible({ report: undefined, now: 0 })).toBe(false)
  })
})
