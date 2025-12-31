import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_SESSION_BLOCKED_EVENT,
  __resetAuthFetchBoundaryForTests,
  installAuthFetchBoundary,
} from '../../src/lib/authFetchBoundary.js'

function response(status, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers) }
}

function createHarness(fetchImpl) {
  const target = {
    fetch: fetchImpl,
    location: { origin: 'https://dashboard.example' },
  }
  return { target, eventTarget: new EventTarget() }
}

async function flushRecovery() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('src/lib/authFetchBoundary', () => {
  afterEach(() => {
    __resetAuthFetchBoundaryForTests()
  })

  it('classifies WWW-Authenticate 401 as a blocking Basic gate', async () => {
    const originalFetch = vi.fn(async () =>
      response(401, { 'WWW-Authenticate': 'Basic realm="jcv dashboard"' })
    )
    const bootstrap = vi.fn()
    const { target, eventTarget } = createHarness(originalFetch)
    const blocked = vi.fn()
    eventTarget.addEventListener(AUTH_SESSION_BLOCKED_EVENT, blocked)
    installAuthFetchBoundary({ target, eventTarget, bootstrap })

    await target.fetch('/api/twse')

    expect(bootstrap).not.toHaveBeenCalled()
    expect(blocked).toHaveBeenCalledTimes(1)
    expect(blocked.mock.calls[0][0].detail).toMatchObject({
      status: 'auth-required',
      reason: 'basic_auth_required',
      url: '/api/twse',
    })
  })

  it('single-flights app-claim 401 recovery and reloads after bootstrap succeeds', async () => {
    const originalFetch = vi.fn(async () => response(401))
    let resolveBootstrap
    const bootstrap = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveBootstrap = resolve
        })
    )
    const reload = vi.fn()
    const { target, eventTarget } = createHarness(originalFetch)
    installAuthFetchBoundary({ target, eventTarget, bootstrap, reload })

    await Promise.all([target.fetch('/api/twse'), target.fetch('/api/brain?action=brain')])
    expect(bootstrap).toHaveBeenCalledTimes(1)

    resolveBootstrap({ status: 'ready', reason: 'bootstrap_succeeded' })
    await flushRecovery()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows the blocking gate only after app-claim recovery fails', async () => {
    const originalFetch = vi.fn(async () => response(401))
    const bootstrap = vi.fn(async () => ({
      status: 'retryable-error',
      reason: 'server_error',
    }))
    const { target, eventTarget } = createHarness(originalFetch)
    const blocked = vi.fn()
    eventTarget.addEventListener(AUTH_SESSION_BLOCKED_EVENT, blocked)
    installAuthFetchBoundary({ target, eventTarget, bootstrap })

    await target.fetch('/api/research')
    expect(blocked).not.toHaveBeenCalled()
    await flushRecovery()

    expect(blocked).toHaveBeenCalledTimes(1)
    expect(blocked.mock.calls[0][0].detail).toMatchObject({
      status: 'retryable-error',
      reason: 'server_error',
    })
  })

  it('never transparently resends a mutation after recovering its 401', async () => {
    const originalFetch = vi.fn(async () => response(401))
    const bootstrap = vi.fn(async () => ({
      status: 'ready',
      reason: 'bootstrap_succeeded',
    }))
    const reload = vi.fn()
    const { target, eventTarget } = createHarness(originalFetch)
    installAuthFetchBoundary({ target, eventTarget, bootstrap, reload })

    await target.fetch('/api/brain', { method: 'PATCH', body: '{}' })
    await flushRecovery()

    expect(originalFetch).toHaveBeenCalledTimes(1)
    expect(originalFetch).toHaveBeenCalledWith('/api/brain', {
      method: 'PATCH',
      body: '{}',
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('is HMR-safe and throttles repeated Basic gate notifications', async () => {
    const originalFetch = vi.fn(async () =>
      response(401, { 'WWW-Authenticate': 'Basic realm="jcv dashboard"' })
    )
    const { target, eventTarget } = createHarness(originalFetch)
    const blocked = vi.fn()
    eventTarget.addEventListener(AUTH_SESSION_BLOCKED_EVENT, blocked)
    const clock = vi.fn(() => 10_000)

    installAuthFetchBoundary({ target, eventTarget, now: clock, throttleMs: 2_000 })
    const patchedFetch = target.fetch
    installAuthFetchBoundary({ target, eventTarget, now: clock, throttleMs: 2_000 })
    expect(target.fetch).toBe(patchedFetch)

    await target.fetch('/api/twse')
    await target.fetch('/api/research')

    expect(originalFetch).toHaveBeenCalledTimes(2)
    expect(blocked).toHaveBeenCalledTimes(1)
  })

  it('ignores non-API and bootstrap responses to avoid recursive recovery', async () => {
    const originalFetch = vi.fn(async () => response(401))
    const bootstrap = vi.fn()
    const { target, eventTarget } = createHarness(originalFetch)
    installAuthFetchBoundary({ target, eventTarget, bootstrap })

    await target.fetch('/asset.json')
    await target.fetch('/api/session/bootstrap')
    await flushRecovery()

    expect(bootstrap).not.toHaveBeenCalled()
  })
})
