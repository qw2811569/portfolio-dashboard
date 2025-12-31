// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useHoldingsPriceIndex } from '../../src/hooks/useHoldingsPriceIndex.js'
import { API_ENDPOINTS } from '../../src/lib/apiEndpoints.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function response(payload, ok = true) {
  return { ok, status: ok ? 200 : 503, json: () => Promise.resolve(payload) }
}

describe('useHoldingsPriceIndex', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('starts idle, fetches the encoded id, and exposes ready data', async () => {
    const payload = { status: 'ready' }
    const fetchMock = vi.fn().mockResolvedValue(response(payload))
    vi.stubGlobal('fetch', fetchMock)
    const { result, rerender } = renderHook(({ id }) => useHoldingsPriceIndex(id), {
      initialProps: { id: '' },
    })
    expect(result.current.status).toBe('idle')
    expect(fetchMock).not.toHaveBeenCalled()

    rerender({ id: 'a/b' })
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.data).toBe(payload)
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_ENDPOINTS.HOLDINGS_PRICE_INDEX}?portfolioId=a%2Fb`,
      { signal: expect.any(AbortSignal) }
    )
  })

  it('separates unavailable payloads from transport errors and retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ status: 'unavailable', reason: 'head_missing' }))
      .mockResolvedValueOnce(response({ error: 'storage down' }, false))
      .mockResolvedValueOnce(response({ status: 'ready' }))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useHoldingsPriceIndex('me'))
    await waitFor(() => expect(result.current.status).toBe('unavailable'))
    expect(result.current.data.reason).toBe('head_missing')

    act(() => result.current.retry())
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error.message).toBe('storage down')

    act(() => result.current.retry())
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['malformed JSON', { ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad JSON')) }],
    ['missing status', response({ reason: 'head_missing' })],
    ['unknown status', response({ status: 'pending', reason: 'head_missing' })],
  ])('treats a 200 %s response as an error, never unavailable', async (_label, reply) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply))
    const { result } = renderHook(() => useHoldingsPriceIndex('me'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeInstanceOf(Error)
  })

  it('keeps the HTTP status when an error response is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
      })
    )
    const { result } = renderHook(() => useHoldingsPriceIndex('me'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.data).toBeNull()
    expect(result.current.error.message).toBe('HTTP 502')
  })

  it('ignores an old response.json completion after portfolio switch and empty id', async () => {
    const firstJson = deferred()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => firstJson.promise })
      .mockResolvedValueOnce(response({ status: 'ready', portfolioId: 'B' }))
    vi.stubGlobal('fetch', fetchMock)
    const { result, rerender } = renderHook(({ id }) => useHoldingsPriceIndex(id), {
      initialProps: { id: 'A' },
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const oldSignal = fetchMock.mock.calls[0][1].signal

    rerender({ id: 'B' })
    await waitFor(() => expect(result.current.data?.portfolioId).toBe('B'))
    expect(oldSignal.aborted).toBe(true)
    await act(async () => firstJson.resolve({ status: 'ready', portfolioId: 'A' }))
    expect(result.current.data.portfolioId).toBe('B')

    rerender({ id: '' })
    expect(result.current).toMatchObject({ status: 'idle', data: null, loading: false })
  })

  it('ignores an old rejection after retry while the new request is pending', async () => {
    const firstJson = deferred()
    const second = deferred()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => firstJson.promise })
      .mockImplementationOnce(() => second.promise)
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useHoldingsPriceIndex('me'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    act(() => result.current.retry())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await act(async () => firstJson.reject(new Error('old failure')))
    expect(result.current.status).toBe('loading')
    await act(async () => second.resolve(response({ status: 'ready' })))
    await waitFor(() => expect(result.current.status).toBe('ready'))
  })
})
