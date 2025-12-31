import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTrackedStocksSync } from '../../src/hooks/useTrackedStocksSync.js'

function createStorageMock(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]))

  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(key, String(value))
    }),
    removeItem: vi.fn((key) => {
      store.delete(key)
    }),
    clear: vi.fn(() => {
      store.clear()
    }),
    key: vi.fn((index) => Array.from(store.keys())[index] || null),
    get length() {
      return store.size
    },
  }
}

function installStorage(seed = {}) {
  const storage = createStorageMock(seed)
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return storage
}

describe('hooks/useTrackedStocksSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installStorage()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('debounces holdings changes and posts tracked stocks to the sync endpoint', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        totalTracked: 2,
        lastSyncedAt: '2026-04-19T06:00:00.000Z',
      }),
    })

    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'me',
        holdings: [
          { code: '2330', name: '台積電', type: '股票', qty: 1 },
          { code: '2454', name: '聯發科', type: '股票', qty: 2 },
        ],
        fetchImpl,
      })
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999)
    })
    expect(fetchImpl).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
      await Promise.resolve()
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith('/api/tracked-stocks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        portfolioId: 'me',
        pid: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      }),
      signal: expect.any(AbortSignal),
    })

    const syncState = JSON.parse(localStorage.getItem('pf-me-tracked-sync-v1'))
    expect(syncState).toMatchObject({
      portfolioId: 'me',
      status: 'fresh',
      totalTracked: 2,
      source: 'live-sync',
      lastSyncedAt: '2026-04-19T06:00:00.000Z',
    })
  })

  it('records the last attempt and preserves the last successful sync on failure', async () => {
    installStorage({
      'pf-me-tracked-sync-v1': {
        portfolioId: 'me',
        status: 'fresh',
        lastSyncedAt: '2026-04-18T06:00:00.000Z',
        totalTracked: 1,
        source: 'live-sync',
      },
    })

    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'))

    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'me',
        holdings: [{ code: '2317', name: '鴻海', type: '股票', qty: 3 }],
        fetchImpl,
      })
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const syncState = JSON.parse(localStorage.getItem('pf-me-tracked-sync-v1'))
    expect(syncState).toMatchObject({
      portfolioId: 'me',
      status: 'failed',
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
      source: 'live-sync',
      lastError: 'network down',
      errorStatus: '5xx',
    })
    expect(syncState.lastAttemptAt).toBeTruthy()
  })

  it('does not restart the debounce when a price merge preserves the tracked-stock payload', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        totalTracked: 1,
        lastSyncedAt: '2026-07-26T06:00:00.000Z',
      }),
    })
    const initialHoldings = [{ code: '2330', name: '台積電', type: '股票', qty: 1, price: 1000 }]
    const { rerender } = renderHook(
      ({ holdings }) =>
        useTrackedStocksSync({
          activePortfolioId: 'me',
          holdings,
          fetchImpl,
        }),
      { initialProps: { holdings: initialHoldings } }
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })

    rerender({
      holdings: initialHoldings.map((holding) => ({ ...holding, price: 1010 })),
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      await Promise.resolve()
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [, request] = fetchImpl.mock.calls[0]
    expect(JSON.parse(request.body)).toEqual({
      portfolioId: 'me',
      pid: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
  })

  it('does not abort an in-flight sync when a price-only holdings render arrives', async () => {
    let finishRequest = () => {}
    const fetchImpl = vi.fn((_url, { signal }) => {
      return new Promise((resolve, reject) => {
        finishRequest = () =>
          resolve({
            ok: true,
            json: async () => ({
              totalTracked: 1,
              lastSyncedAt: '2026-07-26T06:05:00.000Z',
            }),
          })
        signal.addEventListener(
          'abort',
          () => {
            reject(new DOMException('aborted', 'AbortError'))
          },
          { once: true }
        )
      })
    })
    const initialHoldings = [{ code: '2454', name: '聯發科', type: '股票', qty: 2, price: 1400 }]
    const { rerender } = renderHook(
      ({ holdings }) =>
        useTrackedStocksSync({
          activePortfolioId: 'me',
          holdings,
          fetchImpl,
          debounceMs: 10,
        }),
      { initialProps: { holdings: initialHoldings } }
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const inFlightSignal = fetchImpl.mock.calls[0][1].signal

    rerender({
      holdings: initialHoldings.map((holding) => ({ ...holding, price: 1410 })),
    })

    expect(inFlightSignal.aborted).toBe(false)

    await act(async () => {
      finishRequest()
      await Promise.resolve()
    })

    const syncState = JSON.parse(localStorage.getItem('pf-me-tracked-sync-v1'))
    expect(syncState).toMatchObject({
      status: 'fresh',
      totalTracked: 1,
      lastSyncedAt: '2026-07-26T06:05:00.000Z',
    })
  })
  it.each(['自建組合', '示範乙'])(
    'does not sync an explicitly local-only portfolio named %s',
    async (name) => {
      installStorage({
        'pf-portfolios-v1': [{ id: 'p-custom', name, trackedStocksLocalOnly: true }],
      })
      const fetchImpl = vi.fn()
      const onStateChange = vi.fn()
      renderHook(() =>
        useTrackedStocksSync({
          activePortfolioId: 'p-custom',
          holdings: [{ code: '2330', name: '台積電' }],
          fetchImpl,
          onStateChange,
        })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(onStateChange).not.toHaveBeenCalled()
      expect(localStorage.setItem).not.toHaveBeenCalled()
    }
  )

  it('preserves the legacy dynamic Demoinsider id and payload without inferring an owner', async () => {
    installStorage({ 'pf-portfolios-v1': [{ id: 'p-legacy', name: '示範乙' }] })
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ totalTracked: 1 }) })
    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'p-legacy',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      portfolioId: 'p-legacy',
      pid: 'p-legacy',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
  })

  it('cancels a pending debounce when the registry opts out', async () => {
    const fetchImpl = vi.fn()
    const { rerender } = renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'p-local',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
    )
    rerender()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(localStorage.getItem('pf-p-local-tracked-sync-v1')).toBeNull()
  })

  it.each(['success', 'failure'])(
    'does not commit a late %s after opting out even when fetch ignores abort',
    async (outcome) => {
      let finish
      const fetchImpl = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            finish = { resolve, reject }
          })
      )
      const onStateChange = vi.fn()
      const { rerender } = renderHook(() =>
        useTrackedStocksSync({
          activePortfolioId: 'p-local',
          holdings: [{ code: '2330', name: '台積電' }],
          fetchImpl,
          onStateChange,
        })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      localStorage.setItem(
        'pf-portfolios-v1',
        JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
      )
      rerender()
      await act(async () => {
        if (outcome === 'success')
          finish.resolve({ ok: true, json: async () => ({ totalTracked: 1 }) })
        else finish.reject(new Error('late failure'))
      })
      expect(localStorage.getItem('pf-p-local-tracked-sync-v1')).toBeNull()
      expect(onStateChange).not.toHaveBeenCalled()
    }
  )
  it('does not upload when a stale tab drops the active portfolio from a valid registry', async () => {
    installStorage({ 'pf-portfolios-v1': [{ id: 'me', name: '我' }] })
    const fetchImpl = vi.fn()
    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'p-orphan',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl,
      })
    )
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })

  it('does not schedule timers for a local-only registry entry', () => {
    installStorage({ 'pf-portfolios-v1': [{ id: 'p-local', trackedStocksLocalOnly: true }] })
    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'p-local',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl: vi.fn(),
      })
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rechecks the registry before sending even without a rerender', async () => {
    const fetchImpl = vi.fn()
    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'p-local',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl,
      })
    )
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each(['success', 'failure'])(
    'ignores a legacy portfolio late %s after the holdings signature changes',
    async (outcome) => {
      let finish
      const fetchImpl = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            finish = { resolve, reject }
          })
      )
      const onStateChange = vi.fn()
      const { rerender } = renderHook(
        ({ holdings }) =>
          useTrackedStocksSync({
            activePortfolioId: 'me',
            holdings,
            fetchImpl,
            onStateChange,
          }),
        { initialProps: { holdings: [{ code: '2330', name: '台積電' }] } }
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      rerender({ holdings: [{ code: '2454', name: '聯發科' }] })
      await act(async () => {
        if (outcome === 'success')
          finish.resolve({ ok: true, json: async () => ({ totalTracked: 1 }) })
        else finish.reject(new Error('late legacy failure'))
      })
      expect(localStorage.getItem('pf-me-tracked-sync-v1')).toBeNull()
      expect(onStateChange).not.toHaveBeenCalled()
    }
  )
  it('keeps the legacy route when the registry cannot be parsed', async () => {
    localStorage.setItem('pf-portfolios-v1', '{not json')
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ totalTracked: 1 }) })
    renderHook(() =>
      useTrackedStocksSync({
        activePortfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電' }],
        fetchImpl,
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
