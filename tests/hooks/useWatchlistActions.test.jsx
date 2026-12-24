import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useWatchlistActions } from '../../src/hooks/useWatchlistActions.js'

function createRealStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
    clear: () => store.clear(),
  }
}

describe('useWatchlistActions', () => {
  let prevStorage
  let storage
  let mockSetWatchlist
  let watchlistState

  beforeEach(() => {
    prevStorage = globalThis.localStorage
    storage = createRealStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
    watchlistState = [
      {
        code: '2330',
        name: '台積電',
        price: 600,
        target: 700,
        status: '觀察',
        catalyst: 'AI 趨勢',
        scKey: 'info',
        note: '',
      },
      {
        code: '2382',
        name: '廣達',
        price: 1500,
        target: 1800,
        status: '買進',
        catalyst: 'AI 伺服器',
        scKey: 'warning',
        note: '',
      },
    ]
    storage.setItem('pf-me-watchlist-v1', JSON.stringify(watchlistState))
    mockSetWatchlist = vi.fn((updater) => {
      if (typeof updater === 'function') {
        watchlistState = updater(watchlistState)
      } else {
        watchlistState = updater
      }
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    })
  })

  describe('upsertWatchlist', () => {
    it('should add new watchlist item', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const newItem = {
        code: '2454',
        name: '聯發科',
        price: 1200,
        target: 1400,
        status: '觀察',
        catalyst: '5G 趨勢',
        scKey: 'blue',
        note: '測試',
      }

      const success = result.current.upsertWatchlist(newItem)

      expect(success).toBe(true)
      expect(mockSetWatchlist).toHaveBeenCalled()
      expect(watchlistState).toHaveLength(3)
      expect(watchlistState.find((i) => i.code === '2454')).toMatchObject({ scKey: 'info' })
    })

    it('should update existing watchlist item', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const duplicateAdd = {
        code: '2330',
        name: '台積電',
        price: 650,
        target: 750,
        status: '買進',
        catalyst: 'AI 伺服器爆發',
        scKey: 'teal',
        note: '更新',
      }

      const outcome = result.current.upsertWatchlist(duplicateAdd)

      expect(outcome).toMatchObject({
        ok: false,
        duplicate: true,
        error: '清單裡已經有這一檔',
      })
      expect(mockSetWatchlist).not.toHaveBeenCalled()
      expect(watchlistState).toHaveLength(2)
      expect(watchlistState.find((i) => i.code === '2330')).toMatchObject({
        code: '2330',
        name: '台積電',
        price: 600,
        target: 700,
        status: '觀察',
        catalyst: 'AI 趨勢',
        scKey: 'info',
        note: '',
      })
    })

    it('should update with editingCode parameter', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const updatedItem = {
        code: '2454',
        name: '聯發科（更新）',
        price: 700,
        target: 800,
      }

      result.current.upsertWatchlist(updatedItem, '2330')

      expect(watchlistState).toHaveLength(2)
      expect(watchlistState.find((i) => i.code === '2330')).toBeUndefined()
      expect(watchlistState.find((i) => i.code === '2454')).toBeDefined()
    })

    it('blocks editing a code into an existing code so the existing row and note stay intact', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      const outcome = result.current.upsertWatchlist(
        {
          code: '2382',
          name: '廣達（不應覆蓋）',
          currentPrice: 1510,
          entryPrice: 1450,
          status: '等待回檔',
          note: 'should not overwrite',
        },
        '2330'
      )

      expect(outcome).toMatchObject({
        ok: false,
        duplicate: true,
        error: '清單裡已經有這一檔',
      })
      expect(watchlistState).toHaveLength(2)
      expect(watchlistState.find((item) => item.code === '2382')).toMatchObject({
        code: '2382',
        name: '廣達',
        note: '',
      })
      expect(watchlistState.find((item) => item.code === '2330')).toBeDefined()
    })

    it('blocks adding a code that already exists in the list', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      const outcome = result.current.upsertWatchlist({
        code: '2330',
        name: '台積電（重複）',
        note: 'should not overwrite',
      })

      expect(outcome).toMatchObject({
        ok: false,
        duplicate: true,
        error: '清單裡已經有這一檔',
      })
      expect(watchlistState.find((item) => item.code === '2330').catalyst).toBe('AI 趨勢')
    })

    it('should reject item without code', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const invalidItem = { name: 'No Code', price: 100 }

      const success = result.current.upsertWatchlist(invalidItem)

      expect(success).toBe(false)
      expect(mockSetWatchlist).not.toHaveBeenCalled()
    })

    it('should reject item without name', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const invalidItem = { code: '9999', price: 100 }

      const success = result.current.upsertWatchlist(invalidItem)

      expect(success).toBe(false)
      expect(mockSetWatchlist).not.toHaveBeenCalled()
    })

    it('should handle zero price and target', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const newItem = {
        code: '1234',
        name: 'Test',
        price: 0,
        target: 0,
      }

      result.current.upsertWatchlist(newItem)

      expect(watchlistState.find((i) => i.code === '1234').currentPrice).toBe(0)
      expect(watchlistState.find((i) => i.code === '1234').entryPrice).toBe(0)
      expect(watchlistState.find((i) => i.code === '1234').asOf).toBeNull()
    })

    it('should normalize watchlist after upsert', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const newItem = {
        code: '5678',
        name: 'Normalization Test',
        price: 100,
        target: 120,
      }

      result.current.upsertWatchlist(newItem)

      expect(watchlistState).toBeDefined()
      expect(Array.isArray(watchlistState)).toBe(true)
    })

    it('normalizes invalid scKey values to the canonical info fallback', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      result.current.upsertWatchlist({
        code: '6789',
        name: 'Fallback Test',
        price: 88,
        target: 100,
        scKey: 'green',
      })

      expect(watchlistState.find((item) => item.code === '6789')).toMatchObject({ scKey: 'info' })
    })
  })

  describe('removeWatchlist', () => {
    it('should remove existing item', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      result.current.removeWatchlist('2330')

      expect(watchlistState).toHaveLength(1)
      expect(watchlistState.find((i) => i.code === '2330')).toBeUndefined()
    })

    it('should handle non-existent code', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )
      const initialLength = watchlistState.length

      result.current.removeWatchlist('9999')

      expect(watchlistState).toHaveLength(initialLength)
    })

    it('should normalize watchlist after remove', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      result.current.removeWatchlist('2330')

      expect(Array.isArray(watchlistState)).toBe(true)
    })

    it('should handle empty watchlist', () => {
      watchlistState = []
      storage.setItem('pf-me-watchlist-v1', JSON.stringify([]))
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      result.current.removeWatchlist('2330')

      expect(watchlistState).toHaveLength(0)
    })
  })

  describe('hook interface', () => {
    it('should return upsertWatchlist and removeWatchlist', () => {
      const { result } = renderHook(() =>
        useWatchlistActions({ portfolioId: 'me', setWatchlist: mockSetWatchlist })
      )

      expect(result.current.upsertWatchlist).toBeDefined()
      expect(result.current.removeWatchlist).toBeDefined()
      expect(typeof result.current.upsertWatchlist).toBe('function')
      expect(typeof result.current.removeWatchlist).toBe('function')
    })
  })
})

describe('#1189 watchlist persistence boundary', () => {
  let prevStorage
  let storage

  beforeEach(() => {
    prevStorage = globalThis.localStorage
    storage = createRealStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    })
  })

  it('preserves declared types through add/edit and normalizes all rows only on a write', () => {
    let rows = [
      { code: 'A', name: '任意', type: ' 權証 ' },
      { code: 'B', name: '任意', type: 'index' },
    ]
    storage.setItem('pf-p2-watchlist-v1', JSON.stringify(rows))
    const setWatchlist = vi.fn((update) => {
      rows = typeof update === 'function' ? update(rows) : update
    })
    const { result } = renderHook(() => useWatchlistActions({ portfolioId: 'p2', setWatchlist }))
    expect(setWatchlist).not.toHaveBeenCalled()
    expect(rows[0].type).toBe(' 權証 ')
    result.current.upsertWatchlist({ code: 'C', name: '指數測試', type: '指數' })
    expect(rows.find((r) => r.code === 'A').type).toBe('權證')
    expect(rows.find((r) => r.code === 'B')).not.toHaveProperty('type')
    expect(rows.find((r) => r.code === 'C').type).toBe('指數')
    result.current.upsertWatchlist({ code: 'C', name: '債券測試', type: '債券' }, 'C')
    expect(rows.find((r) => r.code === 'C').type).toBe('債券')
    result.current.removeWatchlist('B')
    expect(rows.map((r) => r.type)).toEqual(['權證', '債券'])
  })
})
