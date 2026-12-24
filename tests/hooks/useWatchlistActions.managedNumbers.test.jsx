// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWatchlistActions } from '../../src/hooks/useWatchlistActions.js'

afterEach(() => vi.unstubAllGlobals())

describe('watchlist price date', () => {
  it('currentPrice: a stored 1,080 saved again unchanged keeps its old date', () => {
    const rows = [
      { code: '9901', name: '測試甲', currentPrice: '1,080', entryPrice: 0, asOf: '2026-07-01' },
    ]
    const store = new Map([['pf-me-watchlist-v1', JSON.stringify(rows)]])
    vi.stubGlobal('localStorage', {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      key: (index) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
    })
    let state = rows
    const setWatchlist = (next) => {
      state = typeof next === 'function' ? next(state) : next
    }
    const { result } = renderHook(() => useWatchlistActions({ portfolioId: 'me', setWatchlist }))
    result.current.upsertWatchlist({ ...rows[0], currentPrice: '1080' }, '9901')
    expect(state[0]).toMatchObject({ currentPrice: 1080, asOf: '2026-07-01' })
  })
})
