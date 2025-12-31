import { useEffect, useRef, useState } from 'react'

export function usePostCloseSelfHealSync({
  ready,
  viewMode,
  portfolioViewMode,
  shouldTriggerPostCloseSelfHeal,
  activePortfolioId,
  todayMarketClock,
  priceSelfHealRef,
  syncPostClosePrices,
}) {
  const syncRef = useRef(syncPostClosePrices)
  useEffect(() => {
    syncRef.current = syncPostClosePrices
  }, [syncPostClosePrices])
  const [retryWake, setRetryWake] = useState(0)

  useEffect(() => {
    if (!ready || viewMode !== portfolioViewMode || !shouldTriggerPostCloseSelfHeal) return
    const healKey = `${activePortfolioId}:${todayMarketClock.marketDate}`
    const decision = syncRef.current.getPriceRetryDecision?.()
    if (decision?.reason === 'complete' || decision?.reason === 'already-synced') {
      priceSelfHealRef.current[healKey] = true
      return
    }
    // New tracked codes or a later failed manual repair can invalidate a
    // successful mark. The producer rechecks current coverage before retry.
    if (decision && priceSelfHealRef.current[healKey] === true)
      delete priceSelfHealRef.current[healKey]
    if (decision && !decision.allowed && decision.reason !== 'backoff') return
    if (decision?.reason === 'backoff') {
      const timer = setTimeout(() => setRetryWake((value) => value + 1), decision.delayMs)
      return () => clearTimeout(timer)
    }

    if (priceSelfHealRef.current[healKey]) return
    priceSelfHealRef.current[healKey] = 'pending'
    let disposed = false
    syncRef
      .current({ silent: true, force: true })
      .then(() => {
        const next = syncRef.current.getPriceRetryDecision?.()
        if (!next || next.reason === 'complete' || next.reason === 'already-synced')
          priceSelfHealRef.current[healKey] = true
      })
      .catch((error) => {
        console.warn('[pf] post-close self-heal sync failed', error)
      })
      .finally(() => {
        // Only a completed successful sync owns the daily mark. A deferred
        // or failed attempt releases concurrency so backoff can recover.
        if (priceSelfHealRef.current[healKey] !== true) delete priceSelfHealRef.current[healKey]
        const next = syncRef.current.getPriceRetryDecision?.()
        if (!disposed && (next?.allowed || next?.reason === 'backoff'))
          setRetryWake((value) => value + 1)
      })
    return () => {
      disposed = true
    }
  }, [
    activePortfolioId,
    ready,
    shouldTriggerPostCloseSelfHeal,
    todayMarketClock.marketDate,
    todayMarketClock.minutes,
    viewMode,
    portfolioViewMode,
    priceSelfHealRef,
    syncPostClosePrices,
    retryWake,
  ])
}
