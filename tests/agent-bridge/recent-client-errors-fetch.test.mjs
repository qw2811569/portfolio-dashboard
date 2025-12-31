// @ts-check

import { describe, expect, it, vi } from 'vitest'

import { fetchRecentClientErrors } from '../../agent-bridge-standalone/server/dashboard-snapshot.mjs'

function jsonResponse(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    status: init.status || 200,
    statusText: init.statusText || 'OK',
    headers: { 'Content-Type': 'application/json' },
  })
}

function createTelemetryEntry(index, overrides = {}) {
  const timestamp = new Date(Date.UTC(2026, 5, 1, 0, index, 0)).toISOString()
  return {
    id: `error-${index}`,
    timestamp,
    kind: 'window-error',
    level: 'error',
    error: {
      name: 'TypeError',
      message: `boom ${index}`,
      stack: `stack ${index}`,
    },
    context: {
      scope: 'DashboardPanel',
      title: 'HoldingsView',
    },
    ...overrides,
  }
}

describe('recent client errors telemetry fetch', () => {
  it('fetches telemetry, filters client errors, strips stacks, and keeps the most recent 20', async () => {
    const telemetryEntries = [
      ...Array.from({ length: 25 }, (_, index) => createTelemetryEntry(index)),
      createTelemetryEntry(100, { id: 'vitals', kind: 'web-vitals' }),
      createTelemetryEntry(101, { id: 'warn', level: 'warn' }),
      createTelemetryEntry(102, { id: 'bootstrap', kind: 'bootstrap-error' }),
    ]
    const fetchImpl = vi.fn(async () => jsonResponse({ entries: telemetryEntries }))

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'test-token',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe('http://telemetry.example.test/api/telemetry?action=recent')
    expect(fetchImpl.mock.calls[0][1]?.headers?.Authorization).toMatch(/^Bearer /)
    expect(result.error).toBe('')
    expect(result.entries).toHaveLength(20)
    expect(result.entries[0]).toEqual({
      id: 'error-24',
      timestamp: '2026-06-01T00:24:00.000Z',
      kind: 'window-error',
      level: 'error',
      error: {
        name: 'TypeError',
        message: 'boom 24',
      },
      context: {
        scope: 'DashboardPanel',
        title: 'HoldingsView',
      },
    })
    expect(result.entries.at(-1)?.id).toBe('error-5')
    expect(result.entries.some((entry) => entry.id === 'vitals')).toBe(false)
    expect(result.entries.some((entry) => entry.id === 'warn')).toBe(false)
    expect(result.entries.some((entry) => entry.id === 'bootstrap')).toBe(false)
  })

  it('keeps server-stamped rows ahead of legacy rows with hostile future event times', async () => {
    const legacyFuture = Array.from({ length: 50 }, (_, index) =>
      createTelemetryEntry(index, {
        id: `legacy-future-${index}`,
        timestamp: '2099-01-01T00:00:00.000Z',
      })
    )
    const current = createTelemetryEntry(999, {
      id: 'current-server-stamped',
      timestamp: '2026-07-23T00:00:00.000Z',
      receivedAt: '2026-07-23T00:00:01.000Z',
    })
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        // Canonical API order: trusted server-stamped row first, then legacy.
        entries: [current, ...legacyFuture],
      })
    )

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'test-token',
      fetchImpl,
    })

    expect(result.error).toBe('')
    expect(result.entries).toHaveLength(20)
    expect(result.entries[0]?.id).toBe('current-server-stamped')
    expect(result.entries.some((entry) => entry.id === 'current-server-stamped')).toBe(true)
  })

  it('returns an explicit unavailable shape on upstream 500', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { error: 'telemetry store failed' },
        { status: 500, statusText: 'Internal Server Error' }
      )
    )

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'test-token',
      fetchImpl,
    })

    expect(result.entries).toEqual([])
    expect(result.error).toContain('HTTP 500 Internal Server Error')
    expect(result.error).toContain('telemetry store failed')
    expect(result.fetchedAt).toMatch(/^20/)
  })

  it('preserves telemetry degraded metadata while returning last-known entries', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        entries: [createTelemetryEntry(1)],
        degraded: true,
        storage: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'transient',
          lastKnown: true,
          freshness: {
            status: 'stale',
            action: 'serve',
            asOf: '2026-06-01',
            reason: 'business-stale',
          },
        },
      })
    )

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'test-token',
      fetchImpl,
    })

    expect(result.error).toBe('')
    expect(result.entries).toHaveLength(1)
    expect(result).toMatchObject({
      degraded: true,
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        lastKnown: true,
        freshness: {
          action: 'serve',
        },
      },
    })
  })

  it('returns an explicit unavailable shape on hostile 401', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' })
    )

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'wrong-token',
      fetchImpl,
    })

    expect(result.entries).toEqual([])
    expect(result.error).toContain('HTTP 401 Unauthorized')
    expect(result.error).toContain('Unauthorized')
  })

  it('returns an explicit unavailable shape on timeout', async () => {
    const fetchImpl = vi.fn(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
    )

    const result = await fetchRecentClientErrors({
      telemetryUrl: 'http://telemetry.example.test/api/telemetry',
      authToken: 'test-token',
      fetchImpl,
      timeoutMs: 1,
    })

    expect(result.entries).toEqual([])
    expect(result.error).toBe('telemetry fetch timed out after 1ms')
  })
})
