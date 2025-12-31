// @vitest-environment jsdom
// @ts-check
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'

import { API_ENDPOINTS } from '../../src/lib/apiEndpoints.js'
import { useSilentDropLogSummary } from '../../src/hooks/useSilentDropLogSummary.js'

function okResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  }
}

function errorResponse(payload, status = 503) {
  return {
    ok: false,
    status,
    json: async () => payload,
  }
}

describe('useSilentDropLogSummary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches the summary endpoint and exposes success without React Query', async () => {
    const payload = { ok: true, totalEntries: 0, sources: [] }
    const fetchImpl = vi.fn(async () => okResponse(payload))

    const { result } = renderHook(() => useSilentDropLogSummary({ fetchImpl }))

    await waitFor(() => expect(result.current.status).toBe('success'))
    expect(fetchImpl).toHaveBeenCalledWith(
      `${API_ENDPOINTS.SILENT_DROP_LOG_SUMMARY}?date=today`,
      expect.objectContaining({
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      })
    )
    expect(result.current.summary).toBe(payload)
    expect(result.current.error).toBeNull()
  })

  it('aborts an in-flight request on unmount', async () => {
    let abortSeen = false
    const fetchImpl = vi.fn(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            abortSeen = true
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
    )

    const { unmount } = renderHook(() => useSilentDropLogSummary({ fetchImpl }))

    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    unmount()

    expect(abortSeen).toBe(true)
  })

  it('swallows errors and retains the previous payload on poll failure', async () => {
    const firstPayload = { ok: true, totalEntries: 2, sources: [{ source: 'twse', count: 2 }] }
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(errorResponse({ ok: false, error: 'summary-unavailable' }))
      .mockResolvedValueOnce(okResponse(firstPayload))

    const { result, rerender } = renderHook(
      ({ date }) => useSilentDropLogSummary({ date, fetchImpl, pollIntervalMs: 60 * 1000 }),
      { initialProps: { date: 'today' } }
    )

    await waitFor(() => expect(result.current.status).toBe('success'))
    expect(result.current.summary).toBe(firstPayload)

    rerender({ date: '2026-05-31' })

    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.status).toBe('error'))

    expect(result.current.summary).toBe(firstPayload)
    expect(result.current.error).toBe('summary-unavailable')
    expect(result.current.isError).toBe(true)
  })

  it('treats degraded last-known payloads as usable summaries instead of unavailable', async () => {
    const payload = {
      ok: true,
      totalEntries: 1,
      sources: [{ source: 'twse', count: 1 }],
      degraded: true,
      degradedReason: 'transient',
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        lastKnown: true,
      },
    }
    const fetchImpl = vi.fn(async () => okResponse(payload))

    const { result } = renderHook(() => useSilentDropLogSummary({ fetchImpl }))

    await waitFor(() => expect(result.current.status).toBe('success'))
    expect(result.current.summary).toBe(payload)
    expect(result.current.isError).toBe(false)
    expect(result.current.isDegraded).toBe(true)
    expect(result.current.degradedReason).toBe('transient')
    expect(result.current.error).toBeNull()
  })

  it('formats summary-stale errors as an explicit stale-data message', async () => {
    const fetchImpl = vi.fn(async () =>
      errorResponse({
        ok: false,
        error: 'summary-stale',
        freshness: {
          action: 'reject',
          asOf: '2026-06-16',
          reason: 'storage-too-old',
        },
        storage: {
          source: 'local-cache',
          degraded: true,
        },
      })
    )

    const { result } = renderHook(() => useSilentDropLogSummary({ fetchImpl }))

    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.summary).toBeNull()
    expect(result.current.error).toBe('摘要資料過舊（截至 2026-06-16，超出容許範圍）')
    expect(result.current.isError).toBe(true)
  })
})
