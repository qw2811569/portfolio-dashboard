import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetAuthSessionForTests,
  bootstrapAuthSession,
  getReadableAuthSessionState,
  isReadableAuthSessionAvailable,
  retryBootstrapAuthSession,
} from '../../src/lib/authSession.js'

function readableAuthCookie(payload) {
  return `pf_auth_claim=${encodeURIComponent(JSON.stringify(payload))}`
}

function abortablePendingFetch(_input, init = {}) {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    })
  })
}

describe('src/lib/authSession', () => {
  afterEach(() => {
    __resetAuthSessionForTests()
    vi.useRealTimers()
  })

  it('writes explicit valid/expired states for finite JWT exp values', () => {
    const nowMs = 1_700_000_000_000

    expect(
      getReadableAuthSessionState({
        cookieString: readableAuthCookie({ exp: '1700000300' }),
        nowMs,
      })
    ).toEqual({ available: true, reason: 'valid', exp: 1_700_000_300 })
    expect(
      getReadableAuthSessionState({
        cookieString: readableAuthCookie({ exp: 1_699_999_999 }),
        nowMs,
      })
    ).toEqual({ available: false, reason: 'expired', exp: 1_699_999_999 })
  })

  it.each([
    ['missing', {}],
    ['null', { exp: null }],
    ['NaN-like string', { exp: 'NaN' }],
    ['non-numeric string', { exp: 'tomorrow' }],
    ['boolean', { exp: false }],
    ['array', { exp: [] }],
  ])('downgrades a readable legacy claim with a %s exp to opaque', (_label, payload) => {
    expect(
      getReadableAuthSessionState({
        cookieString: readableAuthCookie(payload),
        nowMs: 1_700_000_000_000,
      })
    ).toEqual({ available: true, reason: 'opaque' })
  })

  it('lets successful bootstrap readiness override an expired readable legacy alias', async () => {
    const staleLegacyCookie = `portfolio_auth_claim=${encodeURIComponent(
      JSON.stringify({ exp: 1_699_999_999 })
    )}`
    expect(
      isReadableAuthSessionAvailable({
        cookieString: staleLegacyCookie,
        nowMs: 1_700_000_000_000,
      })
    ).toBe(false)

    await expect(
      bootstrapAuthSession({
        fetchImpl: vi.fn(async () => ({ ok: true, status: 200 })),
        timeoutMs: 0,
      })
    ).resolves.toMatchObject({ status: 'ready' })

    expect(
      isReadableAuthSessionAvailable({
        cookieString: staleLegacyCookie,
        nowMs: 1_700_000_000_000,
      })
    ).toBe(true)
  })

  it('bootstraps the portfolio auth session with a same-origin credentialed POST', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200 }))

    await expect(bootstrapAuthSession({ fetchImpl, timeoutMs: 0 })).resolves.toEqual({
      status: 'ready',
      reason: 'bootstrap_succeeded',
      httpStatus: 200,
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/session/bootstrap',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      })
    )
  })

  it('classifies a bootstrap 401 as auth-required', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      headers: new Headers({ 'WWW-Authenticate': 'Basic realm="jcv dashboard"' }),
    }))

    await expect(bootstrapAuthSession({ fetchImpl, timeoutMs: 0 })).resolves.toEqual({
      status: 'auth-required',
      reason: 'basic_auth_required',
      httpStatus: 401,
    })
  })

  it('classifies a bootstrap 5xx as retryable', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, headers: new Headers() }))

    await expect(bootstrapAuthSession({ fetchImpl, timeoutMs: 0 })).resolves.toEqual({
      status: 'retryable-error',
      reason: 'server_error',
      httpStatus: 503,
    })
  })

  it('uses a 10 second default deadline and reports timeout without throwing', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(abortablePendingFetch)
    let settled = false

    const resultPromise = bootstrapAuthSession({ fetchImpl }).finally(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await expect(resultPromise).resolves.toEqual({
      status: 'retryable-error',
      reason: 'timeout',
      httpStatus: 0,
    })
  })

  it('reports request failures as retryable instead of throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down')
    })

    await expect(bootstrapAuthSession({ fetchImpl, timeoutMs: 0 })).resolves.toEqual({
      status: 'retryable-error',
      reason: 'request_failed',
      httpStatus: 0,
    })
  })

  it('single-flights concurrent retry attempts and permits a later retry', async () => {
    let resolveFirst
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({ ok: true, status: 200 })

    const first = retryBootstrapAuthSession({ fetchImpl, timeoutMs: 0 })
    const concurrent = retryBootstrapAuthSession({ fetchImpl, timeoutMs: 0 })
    expect(concurrent).toBe(first)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    resolveFirst({ ok: false, status: 503, headers: new Headers() })
    await expect(first).resolves.toMatchObject({ status: 'retryable-error' })

    await expect(retryBootstrapAuthSession({ fetchImpl, timeoutMs: 0 })).resolves.toMatchObject({
      status: 'ready',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
