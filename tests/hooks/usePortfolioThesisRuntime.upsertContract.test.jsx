// @ts-check
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STORAGE_KEYS } from '../../src/constants.js'
import { usePortfolioThesisRuntime } from '../../src/hooks/usePortfolioThesisRuntime.js'

function installStorage() {
  const store = new Map()
  const storage = {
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
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return storage
}

describe('hooks/usePortfolioThesisRuntime upsert contract', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('trims fields and persists upserts through the shared thesis runtime', async () => {
    const storage = installStorage()
    const { result } = renderHook(() => usePortfolioThesisRuntime('me'))

    await act(async () => {
      await result.current.upsertThesis(' 2330 ', {
        reason: '  AI 需求延續  ',
        expectation: '  CoWoS 滿載  ',
        invalidation: '  需求轉弱  ',
      })
    })

    await waitFor(() => expect(result.current.theses).toHaveLength(1))
    expect(result.current.theses[0]).toMatchObject({
      stockId: '2330',
      reason: 'AI 需求延續',
      expectation: 'CoWoS 滿載',
      invalidation: '需求轉弱',
    })

    const stored = JSON.parse(storage.getItem(`${STORAGE_KEYS.THESIS}-me`) || '[]')
    expect(stored).toEqual([
      expect.objectContaining({
        stockId: '2330',
        reason: 'AI 需求延續',
        expectation: 'CoWoS 滿載',
        invalidation: '需求轉弱',
      }),
    ])
  })
})
