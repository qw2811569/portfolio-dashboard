// @vitest-environment jsdom
// @ts-check
import { createElement as h } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalStorageWriteNotice } from '../../src/components/common/LocalStorageWriteNotice.jsx'
import {
  _resetLocalStorageWriteFailureForTest,
  clearLocalStorageWriteFailure,
  reportLocalStorageWriteFailure,
} from '../../src/lib/localStorageQuotaNotice.js'
import { savePortfolioDataSync } from '../../src/lib/portfolioUtils.js'

afterEach(() => {
  cleanup()
  _resetLocalStorageWriteFailureForTest()
})

describe('N14 LocalStorageWriteNotice', () => {
  it('stays hidden when writes succeed and surfaces an alert on QuotaExceededError', () => {
    render(h(LocalStorageWriteNotice))
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()

    act(() => {
      const err = new Error('Storage full')
      err.name = 'QuotaExceededError'
      reportLocalStorageWriteFailure({ key: 'pf-me-holdings-v2', error: err })
    })

    const notice = screen.getByTestId('local-storage-write-notice')
    expect(notice).toHaveAttribute('role', 'alert')
    expect(notice.textContent).toContain('儲存空間已滿')
    expect(notice.textContent).toContain('備份')
    expect(notice.textContent).toContain('不要直接清除網站資料')

    const dismiss = screen.getByTestId('local-storage-write-notice-dismiss')
    expect(dismiss.style.minHeight).toBe('44px')
    fireEvent.click(dismiss)
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()
  })

  it('shows non-quota write error copy and clears automatically when the failing key succeeds again', () => {
    render(h(LocalStorageWriteNotice))
    act(() => {
      reportLocalStorageWriteFailure({
        key: 'pf-me-news-events-v1',
        error: new Error('SecurityError'),
      })
    })
    const notice = screen.getByTestId('local-storage-write-notice')
    expect(notice.textContent).toContain('無法寫入這台的瀏覽器儲存空間')

    act(() => {
      clearLocalStorageWriteFailure('pf-me-news-events-v1')
    })
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()
  })

  it('surfaces alert when savePortfolioDataSync hits quota without deleting any news, and clears on retry success', () => {
    const newsKey = 'pf-me-news-events-v1'
    const originalNews = JSON.stringify([
      {
        id: 'news-old-1',
        date: '2026-01-01',
        recordType: 'news',
        title: '舊新聞保留不可刪',
        source: 'rss',
      },
    ])
    /** @type {Map<string, string>} */
    const store = new Map([[newsKey, originalNews]])
    let failHoldings = true
    vi.stubGlobal('localStorage', {
      getItem: (/** @type {string} */ k) => (store.has(k) ? store.get(k) : null),
      setItem: (/** @type {string} */ k, /** @type {string} */ v) => {
        if (failHoldings && k === 'pf-me-holdings-v2') {
          const err = new Error('Storage full')
          err.name = 'QuotaExceededError'
          throw err
        }
        store.set(k, String(v))
      },
      removeItem: (/** @type {string} */ k) => {
        store.delete(k)
      },
      clear: () => {
        store.clear()
      },
    })
    try {
      render(h(LocalStorageWriteNotice))
      /** @type {{ saved: boolean, value: any }} */
      let result = { saved: true, value: null }
      act(() => {
        result = savePortfolioDataSync('me', 'holdings-v2', [
          { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        ])
      })
      expect(result.saved).toBe(false)
      expect(screen.getByTestId('local-storage-write-notice').textContent).toContain('儲存空間已滿')
      expect(store.get(newsKey)).toBe(originalNews)

      failHoldings = false
      act(() => {
        savePortfolioDataSync('me', 'holdings-v2', [
          { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        ])
      })
      expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()
      expect(store.get(newsKey)).toBe(originalNews)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('tracks failures per key: B recovering keeps A warning; dismissing silences A repeat but new C re-alerts', () => {
    render(h(LocalStorageWriteNotice))
    const quotaErr = new Error('Storage full')
    quotaErr.name = 'QuotaExceededError'

    // A and B fail; B succeeds -> notice must stay up because A is still unsaved.
    act(() => {
      reportLocalStorageWriteFailure({ key: 'pf-me-key-a', error: quotaErr })
      reportLocalStorageWriteFailure({ key: 'pf-me-key-b', error: new Error('SecurityError') })
    })
    expect(screen.getByTestId('local-storage-write-notice').textContent).toContain('儲存空間已滿')

    act(() => {
      clearLocalStorageWriteFailure('pf-me-key-b')
    })
    expect(screen.getByTestId('local-storage-write-notice').textContent).toContain('儲存空間已滿')

    // A also succeeds -> notice disappears.
    act(() => {
      clearLocalStorageWriteFailure('pf-me-key-a')
    })
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()

    // Non-quota remains accurate when a quota-failed key clears first.
    act(() => {
      reportLocalStorageWriteFailure({ key: 'pf-me-key-q', error: quotaErr })
      reportLocalStorageWriteFailure({ key: 'pf-me-key-s', error: new Error('SecurityError') })
    })
    expect(screen.getByTestId('local-storage-write-notice').textContent).toContain('儲存空間已滿')
    act(() => {
      clearLocalStorageWriteFailure('pf-me-key-q')
    })
    expect(screen.getByTestId('local-storage-write-notice').textContent).toContain(
      '無法寫入這台的瀏覽器儲存空間'
    )
    act(() => {
      clearLocalStorageWriteFailure('pf-me-key-s')
    })
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()

    // Dismissing silences repeat failure on A, but a new failing key C re-opens.
    act(() => {
      reportLocalStorageWriteFailure({ key: 'pf-me-key-a', error: quotaErr })
    })
    fireEvent.click(screen.getByTestId('local-storage-write-notice-dismiss'))
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()

    act(() => {
      reportLocalStorageWriteFailure({ key: 'pf-me-key-a', error: quotaErr })
    })
    expect(screen.queryByTestId('local-storage-write-notice')).toBeNull()

    act(() => {
      reportLocalStorageWriteFailure({ key: 'pf-me-key-c', error: quotaErr })
    })
    expect(screen.getByTestId('local-storage-write-notice').textContent).toContain('儲存空間已滿')
  })
})
