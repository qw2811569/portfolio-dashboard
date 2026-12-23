import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { usePostCloseSilentSync } from '../../src/hooks/usePostCloseSilentSync.js'

describe('hooks/usePostCloseSilentSync.js', () => {
  it('does not sync when runtime is not ready', async () => {
    const syncPostClosePrices = vi.fn().mockResolvedValue(undefined)

    renderHook(() =>
      usePostCloseSilentSync({
        ready: false,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices,
      })
    )

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(syncPostClosePrices).not.toHaveBeenCalled()
  })

  it('syncs silently once for each portfolio ritual key', async () => {
    const syncPostClosePrices = vi.fn().mockResolvedValue(undefined)

    const { rerender } = renderHook((props) => usePostCloseSilentSync(props), {
      initialProps: {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices,
      },
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledWith({
        silent: true,
        ritualMode: 'post-close',
        reason: 'post-close-ritual',
      })
    })

    rerender({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'p-2',
      syncPostClosePrices,
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledTimes(2)
    })
  })

  it('does not rerun the same post-close ritual twice on the same day', async () => {
    const syncPostClosePrices = vi.fn().mockResolvedValue(undefined)

    const { rerender } = renderHook((props) => usePostCloseSilentSync(props), {
      initialProps: {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices,
      },
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
    })

    rerender({
      ready: false,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      syncPostClosePrices,
    })
    rerender({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      syncPostClosePrices,
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
  })

  it('keeps failed silent syncs quiet but retries the same ritual key', async () => {
    const syncPostClosePrices = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const props = {
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      activePortfolioId: 'me',
      syncPostClosePrices,
    }
    const { rerender } = renderHook((nextProps) => usePostCloseSilentSync(nextProps), {
      initialProps: props,
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    rerender({
      ...props,
      ready: false,
    })
    rerender({
      ...props,
      ready: true,
    })

    await waitFor(() => expect(syncPostClosePrices).toHaveBeenCalledTimes(2))

    rerender({
      ...props,
      ready: false,
    })
    rerender({
      ...props,
      ready: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(syncPostClosePrices).toHaveBeenCalledTimes(2)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('triggers a new silent sync when only marketDate rolls over to the next trading day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    try {
      const syncPostClosePrices = vi.fn().mockResolvedValue(undefined)
      const baseProps = {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        activePortfolioId: 'me',
        syncPostClosePrices,
        marketDate: '2026-12-29',
      }
      const { rerender } = renderHook((props) => usePostCloseSilentSync(props), {
        initialProps: baseProps,
      })

      await waitFor(() => {
        expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
      })

      vi.setSystemTime(new Date('2026-12-30T14:00:00+08:00'))
      rerender({ ...baseProps, marketDate: '2026-12-30' })

      await waitFor(() => {
        expect(syncPostClosePrices).toHaveBeenCalledTimes(2)
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
