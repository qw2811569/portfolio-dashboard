// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { usePortfolioManagement } from '../../src/hooks/usePortfolioManagement.js'

function createDeferred() {
  let resolve
  const promise = new Promise((nextResolve) => {
    resolve = nextResolve
  })
  return { promise, resolve }
}

describe('hooks/usePortfolioManagement', () => {
  it('excludes missing-price holdings from portfolio summary metrics', () => {
    const { result } = renderHook(() =>
      usePortfolioManagement({
        initialPortfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }],
        initialActivePortfolioId: 'me',
        initialViewMode: 'portfolio',
        activeHoldings: [
          { code: '2317', name: '鴻海', qty: 10, cost: 100, price: 120 },
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: 0 },
          // Has a stored price but no quote for the day: left out, not valued at 50.
          { code: '030001', name: '測試權證', qty: 1000, cost: 40, price: 50 },
        ],
        marketPriceCache: {
          marketDate: '2026-04-24',
          prices: { 2317: { price: 120, yesterday: 118, change: 2, asOf: '2026-04-24' } },
        },
      })
    )

    expect(result.current.portfolioSummaries[0]).toMatchObject({
      holdingCount: 3,
      totalValue: 1200,
      totalPnl: 200,
      retPct: 20,
      missingPriceCount: 2,
      hasIncompleteMetrics: true,
    })
    expect(result.current.portfolioSummaries[0].unpricedHoldings.map((row) => row.code)).toEqual([
      '6488',
      '030001',
    ])
  })

  it('returns null value, pnl, and return for an all-unpriced portfolio', () => {
    const { result } = renderHook(() =>
      usePortfolioManagement({
        initialPortfolios: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }],
        initialActivePortfolioId: 'me',
        initialViewMode: 'portfolio',
        activeHoldings: [
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null },
          { code: '3661', name: '世芯-KY', qty: 10, cost: 3000, price: 0 },
        ],
      })
    )

    expect(result.current.portfolioSummaries[0]).toMatchObject({
      holdingCount: 2,
      totalValue: null,
      totalPnl: null,
      retPct: null,
      missingPriceCount: 2,
      hasIncompleteMetrics: true,
    })
  })

  it('replays the latest queued portfolio switch after an in-flight switch finishes', async () => {
    const flushCurrentPortfolio = vi.fn().mockResolvedValue(undefined)
    const restoreTabForPortfolio = vi.fn()
    const notifySaved = vi.fn()
    const deferredByPid = new Map()
    let hookApi = null

    const loadPortfolio = vi.fn((pid) => {
      const deferred = createDeferred()
      deferredByPid.set(pid, deferred)
      return deferred.promise.then(() => {
        hookApi?.setActivePortfolioId(pid)
      })
    })

    const { result } = renderHook(() => {
      const runtime = usePortfolioManagement({
        initialPortfolios: [
          { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' },
          { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-24' },
        ],
        initialActivePortfolioId: 'me',
        initialViewMode: 'portfolio',
        flushCurrentPortfolio,
        restoreTabForPortfolio,
        loadPortfolio,
        notifySaved,
      })
      hookApi = runtime
      return runtime
    })

    await act(async () => {
      void result.current.switchPortfolio('9990')
    })

    await waitFor(() => {
      expect(result.current.portfolioSwitching).toBe(true)
    })

    await act(async () => {
      void result.current.switchPortfolio('me')
    })

    expect(loadPortfolio).toHaveBeenCalledTimes(1)
    expect(loadPortfolio).toHaveBeenNthCalledWith(1, '9990', 'portfolio')

    await act(async () => {
      deferredByPid.get('9990')?.resolve()
    })

    await waitFor(() => {
      expect(loadPortfolio).toHaveBeenCalledTimes(2)
    })
    expect(loadPortfolio).toHaveBeenNthCalledWith(2, 'me', 'portfolio')

    await act(async () => {
      deferredByPid.get('me')?.resolve()
    })

    await waitFor(() => {
      expect(result.current.portfolioSwitching).toBe(false)
    })

    expect(result.current.activePortfolioId).toBe('me')
    expect(restoreTabForPortfolio).toHaveBeenNthCalledWith(1, '9990')
    expect(restoreTabForPortfolio).toHaveBeenNthCalledWith(2, 'me')
  })
  it('marks new portfolios local-only and preserves the marker through rename', async () => {
    const { result } = renderHook(() =>
      usePortfolioManagement({
        initialPortfolios: [{ id: 'me', name: '我', isOwner: true }],
        initialActivePortfolioId: 'me',
        initialViewMode: 'portfolio',
      })
    )
    await act(async () => {
      await result.current.createPortfolio('示範乙')
    })
    const created = result.current.portfolios.find((item) => item.id !== 'me')
    expect(created).toMatchObject({ name: '示範乙', trackedStocksLocalOnly: true })
    await act(async () => {
      await result.current.renamePortfolio(created.id, '自建改名')
    })
    const registry = JSON.parse(
      localStorage.setItem.mock.calls.filter(([key]) => key === 'pf-portfolios-v1').at(-1)[1]
    )
    expect(registry.find((item) => item.id === created.id)).toMatchObject({
      name: '自建改名',
      trackedStocksLocalOnly: true,
    })
  })
})
