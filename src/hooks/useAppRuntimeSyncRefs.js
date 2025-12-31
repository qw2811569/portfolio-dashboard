import { useEffect, useLayoutEffect, useRef } from 'react'

export function useAppRuntimeSyncRefs({
  activePortfolioIdRef,
  activePortfolioId,
  viewModeRef,
  viewMode,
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
  holdings,
}) {
  const latestHoldingsRef = useRef(holdings)
  useLayoutEffect(() => {
    latestHoldingsRef.current = holdings
  }, [holdings])

  useEffect(() => {
    activePortfolioIdRef.current = activePortfolioId
    viewModeRef.current = viewMode
    portfoliosRef.current = portfolios
    portfolioSetterRef.current = {
      // Wrap setActivePortfolioId so invoking a switch (loadPortfolio calls this via
      // portfolioSetterRef) SYNCHRONOUSLY reflects the new portfolio in activePortfolioIdRef —
      // before React commits the enqueued update. This closes the enqueue-before-commit window
      // where an in-flight daily-analysis run's completion microtask would otherwise still read the
      // old portfolio and cross-write its report into the switched-to portfolio (Codex #753 R3).
      // The passive effect above re-affirms the same value post-commit.
      setActivePortfolioId: (id) => {
        activePortfolioIdRef.current = id
        setActivePortfolioId(id)
      },
      setViewMode,
    }
    bootRuntimeRef.current = {
      activePortfolioId,
      marketPriceQuotes: marketPriceCache?.prices || null,
      applyPortfolioSnapshot,
      setPortfolios,
      setActivePortfolioId,
      setViewMode,
      portfolioTransitionRef,
      getCurrentHoldings: () => latestHoldingsRef.current,
    }
  }, [
    activePortfolioId,
    activePortfolioIdRef,
    applyPortfolioSnapshot,
    bootRuntimeRef,
    marketPriceCache,
    latestHoldingsRef,
    portfolioSetterRef,
    portfolioTransitionRef,
    portfolios,
    portfoliosRef,
    setActivePortfolioId,
    setPortfolios,
    setViewMode,
    viewMode,
    viewModeRef,
  ])
}
