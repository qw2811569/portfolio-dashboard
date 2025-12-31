// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataError } from '../../src/components/common/DataError.jsx'

describe('components/DataError', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders soft copy for auth failures without a fake login destination', () => {
    render(
      <DataError
        status={401}
        resource="analyst-reports"
        loginHref="/login"
        onLogin={vi.fn()}
        onRetry={vi.fn()}
      />
    )

    expect(screen.getByText('需要登入後才能用')).toBeInTheDocument()
    expect(screen.queryByText('重新登入')).toBeNull()
    expect(screen.queryByRole('link', { name: '重新登入' })).toBeNull()
    expect(screen.getByText('重新整理')).toBeInTheDocument()
  })

  it('auto-retries retryable server errors with exponential backoff', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const retryTimes = []
    const onRetry = vi.fn(() => retryTimes.push(Date.now()))

    render(<DataError status="5xx" resource="news" onRetry={onRetry} maxAutoRetries={2} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999)
    })
    expect(onRetry).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(onRetry.mock.calls).toEqual([[]])
    expect(retryTimes).toEqual([1000])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999)
    })
    expect(onRetry.mock.calls).toEqual([[]])
    expect(retryTimes).toEqual([1000])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(onRetry.mock.calls).toEqual([[], []])
    expect(retryTimes).toEqual([1000, 3000])
  })
})
