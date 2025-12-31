// @ts-check
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STORAGE_KEYS } from '../../src/constants.js'
import { usePortfolioThesisRuntime } from '../../src/hooks/usePortfolioThesisRuntime.js'

function createStorageMock(seed = {}) {
  const store = new Map(
    Object.entries(seed).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ])
  )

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

function parseStoredTheses(storage, portfolioId) {
  return JSON.parse(storage.getItem(`${STORAGE_KEYS.THESIS}-${portfolioId}`) || '[]')
}

describe('hooks/usePortfolioThesisRuntime.js', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates a thesis and writes the canonical portfolio storage key', async () => {
    const storage = installStorage()
    const { result } = renderHook(() => usePortfolioThesisRuntime('me'))

    let saved
    await act(async () => {
      saved = await result.current.upsertThesis('2330', {
        reason: 'AI 需求延續',
        expectation: 'CoWoS 產能維持滿載',
        invalidation: '先進封裝需求轉弱',
      })
    })

    expect(saved).toMatchObject({ success: true })
    await waitFor(() => expect(result.current.theses).toHaveLength(1))
    expect(result.current.theses[0]).toMatchObject({
      stockId: '2330',
      reason: 'AI 需求延續',
      expectation: 'CoWoS 產能維持滿載',
      invalidation: '先進封裝需求轉弱',
    })

    expect(parseStoredTheses(storage, 'me')).toEqual([
      expect.objectContaining({
        stockId: '2330',
        reason: 'AI 需求延續',
        expectation: 'CoWoS 產能維持滿載',
        invalidation: '先進封裝需求轉弱',
      }),
    ])
  })

  it('updates an existing active thesis instead of appending a duplicate', async () => {
    const storage = installStorage()
    const { result } = renderHook(() => usePortfolioThesisRuntime('me'))

    await act(async () => {
      await result.current.upsertThesis('2330', {
        reason: '舊理由',
        invalidation: '舊破壞條件',
      })
    })
    await waitFor(() => expect(result.current.theses).toHaveLength(1))
    const thesisId = result.current.theses[0].id

    await act(async () => {
      await result.current.upsertThesis('2330', {
        reason: '新理由',
        expectation: '營收重新加速',
        invalidation: '毛利率連兩季下滑',
      })
    })

    await waitFor(() => expect(result.current.theses[0].reason).toBe('新理由'))
    expect(result.current.theses).toHaveLength(1)
    expect(result.current.theses[0]).toMatchObject({
      id: thesisId,
      stockId: '2330',
      expectation: '營收重新加速',
      invalidation: '毛利率連兩季下滑',
    })
    expect(parseStoredTheses(storage, 'me')).toHaveLength(1)
  })

  it('keeps thesis writes isolated by portfolio id and accepts route-shell aliases', async () => {
    const storage = installStorage()
    const owner = renderHook(() => usePortfolioThesisRuntime('me'))
    const growth = renderHook(() => usePortfolioThesisRuntime('p-growth'))

    await act(async () => {
      await owner.result.current.upsertThesis('2330', {
        note: 'owner note',
        exitPlan: 'owner exit',
      })
    })
    await act(async () => {
      await growth.result.current.upsertThesis('2454', {
        note: 'growth note',
        exitPlan: 'growth exit',
      })
    })

    await waitFor(() => expect(owner.result.current.theses).toHaveLength(1))
    await waitFor(() => expect(growth.result.current.theses).toHaveLength(1))

    expect(parseStoredTheses(storage, 'me')).toEqual([
      expect.objectContaining({
        stockId: '2330',
        reason: 'owner note',
        invalidation: 'owner exit',
      }),
    ])
    expect(parseStoredTheses(storage, 'p-growth')).toEqual([
      expect.objectContaining({
        stockId: '2454',
        reason: 'growth note',
        invalidation: 'growth exit',
      }),
    ])
  })

  it('rejects blank stock ids without writing storage', async () => {
    const storage = installStorage()
    const { result } = renderHook(() => usePortfolioThesisRuntime('me'))

    let saved
    await act(async () => {
      saved = await result.current.upsertThesis('   ', {
        reason: '不應寫入',
        invalidation: '不應寫入',
      })
    })

    expect(saved).toEqual({ success: false })
    expect(storage.setItem).not.toHaveBeenCalled()
  })
})
