// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createElement as h, useState } from 'react'
import { useWatchlistActions } from '../../src/hooks/useWatchlistActions.js'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { normalizeWatchlist } from '../../src/lib/watchlistUtils.js'

const STORAGE_KEY = 'pf-me-watchlist-v1'

function createMemoryStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  }
}

describe('PD-70 item #2 · watchlist formatted price parsing & blocking', () => {
  const originalLocalStorage = globalThis.localStorage
  /** @type {ReturnType<typeof createMemoryStorage>} */
  let memoryStorage

  beforeEach(() => {
    memoryStorage = createMemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    })
  })

  it('parses comma-formatted, fullwidth, decimal, and zero prices and persists via real storage round-trip', () => {
    const readPersisted = () => {
      const raw = memoryStorage.getItem(STORAGE_KEY)
      return raw ? normalizeWatchlist(JSON.parse(raw)) : []
    }
    const persist = (updater) => {
      const prev = readPersisted()
      const next = typeof updater === 'function' ? updater(prev) : updater
      memoryStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeWatchlist(next)))
    }

    const { result } = renderHook(() =>
      useWatchlistActions({ portfolioId: 'me', setWatchlist: persist })
    )

    expect(
      result.current.upsertWatchlist({
        code: '9901',
        name: '測試甲',
        currentPrice: '1,080',
        entryPrice: '1,080',
      })
    ).toBe(true)
    expect(
      result.current.upsertWatchlist({
        code: '9902',
        name: '測試乙',
        currentPrice: '１０８０',
        entryPrice: '１，０８０．５',
      })
    ).toBe(true)
    expect(
      result.current.upsertWatchlist({
        code: '9903',
        name: '測試丙',
        currentPrice: '0',
        entryPrice: '0',
      })
    ).toBe(true)

    const reloaded = readPersisted()
    expect(reloaded.find((item) => item.code === '9901')).toMatchObject({
      currentPrice: 1080,
      entryPrice: 1080,
    })
    expect(reloaded.find((item) => item.code === '9902')).toMatchObject({
      currentPrice: 1080,
      entryPrice: 1080.5,
    })
    expect(reloaded.find((item) => item.code === '9903')).toMatchObject({
      currentPrice: 0,
      entryPrice: 0,
    })
  })

  it('blocks unreadable and negative prices in useWatchlistActions without touching stored data', () => {
    const seed = [{ code: '9901', name: '測試甲', currentPrice: 500, entryPrice: 450 }]
    memoryStorage.setItem(STORAGE_KEY, JSON.stringify(seed))
    const persist = (updater) => {
      const prev = JSON.parse(memoryStorage.getItem(STORAGE_KEY) || '[]')
      const next = typeof updater === 'function' ? updater(prev) : updater
      memoryStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    }

    const { result } = renderHook(() =>
      useWatchlistActions({ portfolioId: 'me', setWatchlist: persist })
    )
    for (const bad of ['—', '12%', 'abc', '1,2', '-5']) {
      act(() => {
        expect(
          result.current.upsertWatchlist({
            code: '9901',
            name: '測試甲',
            currentPrice: bad,
            entryPrice: '450',
          })
        ).toBe(false)
        expect(
          result.current.upsertWatchlist({
            code: '9901',
            name: '測試甲',
            currentPrice: '500',
            entryPrice: bad,
          })
        ).toBe(false)
      })
    }

    expect(JSON.parse(memoryStorage.getItem(STORAGE_KEY) || '[]')).toEqual(seed)
  })

  it('blocks invalid submit in WatchlistPanel UI, shows watchlist-editor-error, and keeps dialog open', () => {
    function Harness() {
      const [rows, setRows] = useState(() => {
        const raw = memoryStorage.getItem(STORAGE_KEY)
        return raw ? normalizeWatchlist(JSON.parse(raw)) : []
      })
      const persist = (updater) => {
        setRows((prev) => {
          const next = typeof updater === 'function' ? updater(prev) : updater
          const normalized = normalizeWatchlist(next)
          memoryStorage.setItem(STORAGE_KEY, JSON.stringify(normalized))
          return normalized
        })
      }
      const { upsertWatchlist } = useWatchlistActions({
        portfolioId: 'me',
        setWatchlist: persist,
      })
      return h(WatchlistPanel, {
        portfolioId: 'me',
        watchlistRows: rows.map((item) => ({ item, relatedEvents: [] })),
        onUpsertItem: upsertWatchlist,
      })
    }

    render(h(Harness))
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    fireEvent.change(screen.getByPlaceholderText('2330'), { target: { value: '9901' } })
    fireEvent.change(screen.getByPlaceholderText('台積電'), { target: { value: '測試甲' } })

    const priceInputs = screen.getAllByPlaceholderText('0')
    fireEvent.change(priceInputs[0], { target: { value: '1,080.5' } })
    fireEvent.change(priceInputs[1], { target: { value: '—' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))

    expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('進場價')
    expect(screen.getByTestId('watchlist-editor-card')).toBeInTheDocument()
    expect(memoryStorage.getItem(STORAGE_KEY)).toBeNull()

    fireEvent.change(priceInputs[1], { target: { value: '１，０８０' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))

    expect(screen.queryByTestId('watchlist-editor-card')).not.toBeInTheDocument()
    const saved = JSON.parse(memoryStorage.getItem(STORAGE_KEY) || '[]')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ code: '9901', currentPrice: 1080.5, entryPrice: 1080 })
  })
})
