// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readTrackedStocksSyncState,
  writeTrackedStocksSyncState,
} from '../../src/lib/trackedStocksSync.js'
import { useUpstreamHealth } from '../../src/hooks/useUpstreamHealth.js'
import { useTrackedStocksSyncStatus } from '../../src/hooks/useTrackedStocksSyncStatus.js'

function writeSyncState(portfolioId, value) {
  window.localStorage.setItem(`pf-${portfolioId}-tracked-sync-v1`, JSON.stringify(value))
}

describe('hooks/useTrackedStocksSyncStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-24T10:00:00.000+08:00'))
    const data = new Map()
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, String(value)),
        clear: () => data.clear(),
      },
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.useRealTimers()
  })

  it('hydrates sync badge updates from storage events across tabs', () => {
    const { result } = renderHook(() => useTrackedStocksSyncStatus('me'))

    expect(result.current.syncState).toBe(null)
    expect(result.current.badge).toBe(null)

    const nextState = {
      portfolioId: 'me',
      status: 'fresh',
      lastAttemptAt: '2026-04-24T09:30:00.000+08:00',
      lastSyncedAt: '2026-04-24T09:30:00.000+08:00',
      totalTracked: 1,
      source: 'live-sync',
      lastError: '',
      errorStatus: null,
    }

    act(() => {
      writeSyncState('me', nextState)
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pf-me-tracked-sync-v1',
          newValue: JSON.stringify(nextState),
        })
      )
    })

    expect(result.current.syncState).toMatchObject({
      portfolioId: 'me',
      status: 'fresh',
      totalTracked: 1,
    })
    expect(result.current.badge?.status).toBe('fresh')
    expect(result.current.badge?.label).toContain('已同步')
  })
  it.each(['fresh', 'failed'])(
    'hides preserved %s receipts and upstream failures for local-only portfolios',
    (status) => {
      localStorage.setItem(
        'pf-portfolios-v1',
        JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
      )
      writeSyncState('p-local', {
        portfolioId: 'p-local',
        status,
        lastSyncedAt: '2026-04-24T09:30:00.000+08:00',
        errorStatus: 503,
      })
      const rawReceipt = localStorage.getItem('pf-p-local-tracked-sync-v1')
      const { result } = renderHook(() => useUpstreamHealth({ activePortfolioId: 'p-local' }))
      expect(result.current.failures.filter(({ source }) => source === 'tracked-stocks')).toEqual(
        []
      )
      const { result: statusResult } = renderHook(() => useTrackedStocksSyncStatus('p-local'))
      expect(statusResult.current).toEqual({ syncState: null, badge: null })
      expect(localStorage.getItem('pf-p-local-tracked-sync-v1')).toBe(rawReceipt)
    }
  )

  it('rechecks the registry across tabs from the registry event alone', () => {
    writeSyncState('p-local', { portfolioId: 'p-local', status: 'failed', errorStatus: 503 })
    const { result } = renderHook(() => useTrackedStocksSyncStatus('p-local'))
    expect(result.current.syncState?.status).toBe('failed')
    act(() => {
      localStorage.setItem(
        'pf-portfolios-v1',
        JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
      )
      window.dispatchEvent(new StorageEvent('storage', { key: 'pf-portfolios-v1' }))
    })
    expect(result.current).toEqual({ syncState: null, badge: null })
  })
  it('rejects a stored receipt belonging to another portfolio', () => {
    writeSyncState('p-a', { portfolioId: 'p-b', status: 'failed', errorStatus: 503 })
    const { result } = renderHook(() => useTrackedStocksSyncStatus('p-a'))
    expect(result.current).toEqual({ syncState: null, badge: null })
  })

  it('does not expose a late sync event for a local-only portfolio', () => {
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
    )
    const { result } = renderHook(() => useTrackedStocksSyncStatus('p-local'))
    act(() => {
      window.dispatchEvent(
        new CustomEvent('pf-tracked-stocks-sync', {
          detail: {
            portfolioId: 'p-local',
            state: { portfolioId: 'p-local', status: 'failed', errorStatus: 503 },
          },
        })
      )
    })
    expect(result.current).toEqual({ syncState: null, badge: null })
  })

  it('blocks direct receipt reads and writes for an opted-out portfolio while preserving bytes', () => {
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([{ id: 'p-local', trackedStocksLocalOnly: true }])
    )
    writeSyncState('p-local', { portfolioId: 'p-local', status: 'failed', errorStatus: 503 })
    const before = localStorage.getItem('pf-p-local-tracked-sync-v1')
    const setItem = vi.spyOn(localStorage, 'setItem')
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    expect(readTrackedStocksSyncState('p-local')).toBeNull()
    expect(
      writeTrackedStocksSyncState('p-local', { portfolioId: 'p-local', status: 'fresh' })
    ).toBeNull()
    expect(setItem).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    expect(localStorage.getItem('pf-p-local-tracked-sync-v1')).toBe(before)
    setItem.mockRestore()
    dispatch.mockRestore()
  })
  it('clears the displayed receipt when another tab clears all storage', () => {
    writeSyncState('p-a', { portfolioId: 'p-a', status: 'failed', errorStatus: 503 })
    const { result } = renderHook(() => useTrackedStocksSyncStatus('p-a'))
    expect(result.current.syncState?.status).toBe('failed')
    act(() => {
      localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
    })
    expect(result.current).toEqual({ syncState: null, badge: null })
  })
})
