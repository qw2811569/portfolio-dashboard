import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_RETRY_PROFILES,
  _resetRetrySpacingForTest,
  classifyFetchFailure,
  retryWithBackoff,
} from '../../api/_lib/retry-with-backoff.js'

function httpError(status, extra = {}) {
  const error = new Error(`HTTP ${status}`)
  error.status = status
  Object.assign(error, extra)
  return error
}

describe('api/_lib/retry-with-backoff', () => {
  afterEach(() => {
    _resetRetrySpacingForTest()
    vi.restoreAllMocks()
  })

  it('retries retryable failures up to maxAttempts with injected sleep and jitter', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const task = vi
      .fn()
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue('ok')

    await expect(
      retryWithBackoff(task, {
        ...DEFAULT_RETRY_PROFILES.singleShot,
        sleep,
        random: () => 0,
        minSpacingMs: 0,
      })
    ).resolves.toBe('ok')

    expect(task).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenNthCalledWith(1, 1000)
    expect(sleep).toHaveBeenNthCalledWith(2, 2000)
  })

  it('does not retry non-retryable 4xx failures', async () => {
    const sleep = vi.fn()
    const onFailedAttempt = vi.fn()
    const task = vi.fn().mockRejectedValue(httpError(400))

    await expect(
      retryWithBackoff(task, {
        ...DEFAULT_RETRY_PROFILES.singleShot,
        sleep,
        onFailedAttempt,
        minSpacingMs: 0,
      })
    ).rejects.toThrow(/HTTP 400/)

    expect(task).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(onFailedAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, willRetry: false })
    )
  })

  it('honors Retry-After up to the cap and stops when upstream asks for too long', async () => {
    const shortSleep = vi.fn().mockResolvedValue(undefined)
    const shortRetry = httpError(429, { headers: { 'retry-after': '3' } })
    const shortTask = vi.fn().mockRejectedValueOnce(shortRetry).mockResolvedValue('ok')

    await expect(
      retryWithBackoff(shortTask, {
        ...DEFAULT_RETRY_PROFILES.interactive,
        sleep: shortSleep,
        minSpacingMs: 0,
      })
    ).resolves.toBe('ok')
    expect(shortSleep).toHaveBeenCalledWith(3000)

    const longRetry = httpError(429, { headers: { 'retry-after': '10' } })
    const longTask = vi.fn().mockRejectedValue(longRetry)
    await expect(
      retryWithBackoff(longTask, {
        ...DEFAULT_RETRY_PROFILES.interactive,
        sleep: vi.fn(),
        minSpacingMs: 0,
      })
    ).rejects.toThrow(/HTTP 429/)
    expect(longTask).toHaveBeenCalledTimes(1)
    expect(classifyFetchFailure(longRetry)).toBe('throttle')
  })

  it('serializes attempts with spacingKey and injected clock', async () => {
    let clock = 1000
    const sleep = vi.fn(async (ms) => {
      clock += ms
    })

    await retryWithBackoff(() => 'first', {
      maxAttempts: 1,
      sleep,
      now: () => clock,
      spacingKey: 'twse',
      minSpacingMs: 1000,
    })
    await retryWithBackoff(() => 'second', {
      maxAttempts: 1,
      sleep,
      now: () => clock,
      spacingKey: 'twse',
      minSpacingMs: 1000,
    })

    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(1000)
  })

  it('classifies common fetch failures', () => {
    expect(classifyFetchFailure(httpError(503))).toBe('5xx')
    expect(classifyFetchFailure(httpError(429))).toBe('throttle')
    expect(
      classifyFetchFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    ).toBe('timeout')
    expect(
      classifyFetchFailure(Object.assign(new Error('bad shape'), { reason: 'shape-mismatch' }))
    ).toBe('shape-mismatch')
    expect(
      classifyFetchFailure(Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' }))
    ).toBe('dns')
  })
})
