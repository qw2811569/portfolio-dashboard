import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAppRuntimeSyncRefs } from '../../src/hooks/useAppRuntimeSyncRefs.js'

describe('hooks/useAppRuntimeSyncRefs.js', () => {
  it('syncs app runtime refs and boot runtime payload together', () => {
    const activePortfolioIdRef = { current: 'old' }
    const viewModeRef = { current: 'overview' }
    const portfoliosRef = { current: [] }
    const portfolioSetterRef = { current: { setActivePortfolioId: null, setViewMode: null } }
    const bootRuntimeRef = { current: null }
    const setActivePortfolioId = vi.fn()
    const setViewMode = vi.fn()
    const setPortfolios = vi.fn()
    const applyPortfolioSnapshot = vi.fn()
    const portfolioTransitionRef = { current: { isHydrating: false, fromPid: 'me', toPid: 'me' } }
    const marketPriceCache = { prices: { 2330: { price: 980 } } }
    const portfolios = [{ id: 'me', name: '主組合' }]
    const holdings = [{ code: '2330', qty: 1 }]

    const { rerender } = renderHook(
      ({ currentHoldings }) =>
        useAppRuntimeSyncRefs({
          activePortfolioIdRef,
          activePortfolioId: 'me',
          viewModeRef,
          viewMode: 'portfolio',
          portfoliosRef,
          portfolios,
          portfolioSetterRef,
          setActivePortfolioId,
          setViewMode,
          bootRuntimeRef,
          marketPriceCache,
          applyPortfolioSnapshot,
          setPortfolios,
          portfolioTransitionRef,
          holdings: currentHoldings,
        }),
      { initialProps: { currentHoldings: holdings } }
    )

    expect(activePortfolioIdRef.current).toBe('me')
    expect(viewModeRef.current).toBe('portfolio')
    expect(portfoliosRef.current).toEqual(portfolios)

    // portfolioSetterRef.current.setViewMode is the raw setter; setActivePortfolioId is now a wrapper
    // that SYNCHRONOUSLY updates activePortfolioIdRef at switch-intent (before React commits) and then
    // delegates to the raw setter — the contract that closes the daily-run enqueue-before-commit
    // cross-write window (Codex #753 R3/R4).
    expect(portfolioSetterRef.current.setViewMode).toBe(setViewMode)
    expect(typeof portfolioSetterRef.current.setActivePortfolioId).toBe('function')
    portfolioSetterRef.current.setActivePortfolioId('demoinsider')
    expect(activePortfolioIdRef.current).toBe('demoinsider')
    expect(setActivePortfolioId).toHaveBeenCalledWith('demoinsider')

    expect(bootRuntimeRef.current).toEqual({
      activePortfolioId: 'me',
      marketPriceQuotes: { 2330: { price: 980 } },
      applyPortfolioSnapshot,
      setPortfolios,
      setActivePortfolioId,
      setViewMode,
      portfolioTransitionRef,
      getCurrentHoldings: expect.any(Function),
    })
    expect(bootRuntimeRef.current.getCurrentHoldings()).toEqual(holdings)

    const editedHoldings = [{ code: '2330', qty: 7 }]
    rerender({ currentHoldings: editedHoldings })
    expect(bootRuntimeRef.current.getCurrentHoldings()).toEqual(editedHoldings)
  })
})
