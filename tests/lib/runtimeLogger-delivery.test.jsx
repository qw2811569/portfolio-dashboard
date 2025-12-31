// @ts-check
// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  captureClientDiagnostic,
  createAnalyticsHttpSink,
  createSentrySink,
  flushRuntimeDiagnosticsQueue,
  registerRuntimeDiagnosticsSink,
  resetRuntimeDiagnosticsState,
} from '../../src/lib/runtimeLogger.js'

const originalFetch = global.fetch

describe('runtimeLogger delivery state', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetRuntimeDiagnosticsState()
    window.sessionStorage.clear()
    window.__PORTFOLIO_RUNTIME_MONITORING__ = {
      analytics: { enabled: true, endpoint: '/api/telemetry' },
      queue: { flushIntervalMs: 5, batchSize: 10 },
      sampleRate: 1,
    }
  })

  afterEach(async () => {
    await flushRuntimeDiagnosticsQueue()
    resetRuntimeDiagnosticsState()
    window.sessionStorage.clear()
    delete window.__PORTFOLIO_RUNTIME_MONITORING__
    global.fetch = originalFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("resolves delivery as 'sent' when the analytics POST succeeds", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ ok: true, accepted: 1 }),
    })
    registerRuntimeDiagnosticsSink(createAnalyticsHttpSink({ endpoint: '/api/telemetry' }))

    const diagnostic = captureClientDiagnostic(
      'error-boundary',
      new Error('sent'),
      {},
      { emitConsole: false }
    )

    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()

    await expect(diagnostic.delivery).resolves.toBe('sent')
  })

  it("resolves delivery as 'local-only' when the analytics POST fails", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    })
    registerRuntimeDiagnosticsSink(createAnalyticsHttpSink({ endpoint: '/api/telemetry' }))

    const diagnostic = captureClientDiagnostic(
      'error-boundary',
      new Error('failed'),
      {},
      { emitConsole: false }
    )

    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()

    await expect(diagnostic.delivery).resolves.toBe('local-only')
    await vi.advanceTimersByTimeAsync(60_000)
    await flushRuntimeDiagnosticsQueue()
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  // #47: a sink that returns { ok: true, accepted: 0, skipped: N } delivered NOTHING and must not
  // resolve to 'sent' — otherwise ErrorBoundary claims「✅ 已送後台」when nothing reached a backend.
  it("resolves delivery as 'local-only' when the Sentry sink accepts nothing (no window.Sentry)", async () => {
    delete window.Sentry
    // Sentry-only: enabled but the global client never loaded → send() returns accepted: 0, skipped: N.
    registerRuntimeDiagnosticsSink(createSentrySink({ useGlobal: true }))

    const diagnostic = captureClientDiagnostic(
      'error-boundary',
      new Error('sentry-noop'),
      {},
      { emitConsole: false }
    )

    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()

    await expect(diagnostic.delivery).resolves.toBe('local-only')
  })

  it("resolves delivery as 'sent' only when a sink actually accepts entries (accepted > 0 gate)", async () => {
    // Tightly isolates the fix: ok:true alone is not enough — accepted must be > 0.
    const zeroAcceptSink = {
      name: 'zero',
      send: vi.fn().mockResolvedValue({ ok: true, accepted: 0 }),
    }
    const realSink = { name: 'real', send: vi.fn().mockResolvedValue({ ok: true, accepted: 1 }) }

    registerRuntimeDiagnosticsSink(zeroAcceptSink)
    const zeroOnly = captureClientDiagnostic(
      'error-boundary',
      new Error('zero'),
      {},
      { emitConsole: false }
    )
    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()
    await expect(zeroOnly.delivery).resolves.toBe('local-only')

    registerRuntimeDiagnosticsSink(realSink)
    const withReal = captureClientDiagnostic(
      'error-boundary',
      new Error('real'),
      {},
      { emitConsole: false }
    )
    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()
    await expect(withReal.delivery).resolves.toBe('sent')
  })

  // R2 (Codex R1): a Sentry client that no-ops (no capture methods, or all web-vitals skipped) must
  // report accepted:0 so the batch stays 'local-only' — the accepted count itself has to be honest.
  it("resolves 'local-only' for a Sentry client with no capture methods (no-op, not a real send)", async () => {
    registerRuntimeDiagnosticsSink(createSentrySink({ client: {} }))

    const diagnostic = captureClientDiagnostic(
      'error-boundary',
      new Error('noop-client'),
      {},
      { emitConsole: false }
    )
    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()
    await expect(diagnostic.delivery).resolves.toBe('local-only')
  })

  it("resolves 'local-only' when the only entries are web-vitals and captureWebVitals is off (all skipped)", async () => {
    const captureMessage = vi.fn()
    registerRuntimeDiagnosticsSink(
      createSentrySink({
        client: { captureMessage, withScope: (cb) => cb({}) },
        captureWebVitals: false,
      })
    )

    const diagnostic = captureClientDiagnostic(
      'web-vital',
      new Error('TTFB good'),
      { metric: { name: 'TTFB', rating: 'good' } },
      { emitConsole: false }
    )
    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()

    await expect(diagnostic.delivery).resolves.toBe('local-only')
    expect(captureMessage).not.toHaveBeenCalled()
  })

  // R2 (Codex R1): shapes a bare `accepted > 0` would misclassify — locked as 'local-only'.
  it.each([
    ['ok:false with a positive accepted', { ok: false, accepted: 5 }],
    ['ok:true with accepted missing entirely', { ok: true }],
    ['ok:true with a truthy non-number accepted (string)', { ok: true, accepted: '1' }],
    ['ok:true with a truthy non-number accepted (boolean)', { ok: true, accepted: true }],
    ['ok:true with NaN accepted', { ok: true, accepted: Number.NaN }],
  ])("resolves 'local-only' for %s", async (_label, value) => {
    registerRuntimeDiagnosticsSink({ name: 'shape', send: vi.fn().mockResolvedValue(value) })

    const diagnostic = captureClientDiagnostic(
      'error-boundary',
      new Error('shape'),
      {},
      { emitConsole: false }
    )
    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()
    await expect(diagnostic.delivery).resolves.toBe('local-only')
  })

  // R3 (Codex R2): per-entry delivery. In ONE batch a captured error and a skipped web-vital must
  // resolve independently — the error 'sent', the web-vital 'local-only' — not both to a batch aggregate.
  it('resolves a mixed batch per-entry: captured error → sent, skipped web-vital → local-only', async () => {
    const captureException = vi.fn()
    const captureMessage = vi.fn()
    registerRuntimeDiagnosticsSink(
      createSentrySink({
        client: { captureException, captureMessage, withScope: (cb) => cb({}) },
        captureWebVitals: false,
      })
    )

    const errorDiag = captureClientDiagnostic(
      'error-boundary',
      new Error('boom'),
      {},
      { emitConsole: false }
    )
    const vitalDiag = captureClientDiagnostic(
      'web-vital',
      new Error('TTFB'),
      { metric: { name: 'TTFB', rating: 'good' } },
      { emitConsole: false }
    )

    await vi.runAllTimersAsync()
    await flushRuntimeDiagnosticsQueue()

    await expect(errorDiag.delivery).resolves.toBe('sent') // captureException ran → delivered
    await expect(vitalDiag.delivery).resolves.toBe('local-only') // skipped → not delivered
    expect(captureException).toHaveBeenCalledTimes(1)
    expect(captureMessage).not.toHaveBeenCalled()
  })
})
