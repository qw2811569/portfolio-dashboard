// @vitest-environment jsdom
// @ts-check
import { createElement as h } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalStorageWriteNotice } from '../../src/components/common/LocalStorageWriteNotice.jsx'
import {
  _resetLocalStorageWriteFailureForTest,
  clearLocalStorageWriteFailure,
  reportLocalStorageWriteFailure,
} from '../../src/lib/localStorageQuotaNotice.js'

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
})
