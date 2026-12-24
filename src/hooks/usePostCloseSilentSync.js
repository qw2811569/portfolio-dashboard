import { useEffect, useRef, useState } from 'react'

function getTaipeiDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

export function usePostCloseSilentSync({
  ready,
  viewMode,
  portfolioViewMode,
  activePortfolioId,
  syncPostClosePrices,
  ritualMode = 'post-close',
  marketDate = null,
}) {
  const ritualSyncRef = useRef({})
  const [retryWake, setRetryWake] = useState(0)
  const syncRef = useRef(syncPostClosePrices)
  useEffect(() => {
    syncRef.current = syncPostClosePrices
  }, [syncPostClosePrices])

  useEffect(() => {
    if (!ready || viewMode !== portfolioViewMode) return

    const ritualKey = `${activePortfolioId}:${ritualMode}:${getTaipeiDateKey()}`
    if (ritualSyncRef.current[ritualKey]) return
    ritualSyncRef.current[ritualKey] = 'pending'

    syncPostClosePrices({
      silent: true,
      ritualMode,
      reason: 'post-close-ritual',
    })
      .then(() => {
        ritualSyncRef.current[ritualKey] = 'done'
        const decision = syncRef.current?.getPriceRetryDecision?.()
        if (decision?.allowed || decision?.reason === 'backoff') setRetryWake((value) => value + 1)
      })
      .catch(() => {
        delete ritualSyncRef.current[ritualKey]
        const decision = syncRef.current?.getPriceRetryDecision?.()
        if (decision?.allowed || decision?.reason === 'backoff') setRetryWake((value) => value + 1)
      })
  }, [
    ready,
    viewMode,
    portfolioViewMode,
    activePortfolioId,
    ritualMode,
    syncPostClosePrices,
    marketDate,
  ])

  // The producer stops after ordinary success, or certified completion when
  // evidence retry is enabled; incomplete attempts retain natural recovery.
  // The durable producer budget owns actual attempts, including reloads. A
  // timer/visibility event never bypasses the existing session gate.
  useEffect(() => {
    if (!ready || viewMode !== portfolioViewMode) return
    const ritualKey = `${activePortfolioId}:${ritualMode}:${getTaipeiDateKey()}`
    if (ritualSyncRef.current[ritualKey] === 'pending') return
    const decision = syncRef.current?.getPriceRetryDecision?.()
    if (!decision || (!decision.allowed && decision.reason !== 'backoff')) return
    let disposed = false
    const retry = () => {
      if (
        disposed ||
        document.visibilityState === 'hidden' ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      )
        return
      const currentDecision = syncRef.current?.getPriceRetryDecision?.()
      if (!currentDecision?.allowed) {
        // Timers use elapsed time, decisions use wall time. Re-arm if a clock
        // adjustment wakes us before the new due time; never drop the chain.
        if (currentDecision?.reason === 'backoff') setRetryWake((value) => value + 1)
        return
      }
      if (ritualSyncRef.current[ritualKey] === 'pending') return
      ritualSyncRef.current[ritualKey] = 'pending'
      syncRef
        .current({ silent: true, evidenceRetry: true, reason: 'price-evidence-retry' })
        .catch(() => {})
        .finally(() => {
          ritualSyncRef.current[ritualKey] = 'done'
          if (!disposed) setRetryWake((value) => value + 1)
        })
    }
    const timer = setTimeout(retry, decision.delayMs || 0)
    document.addEventListener('visibilitychange', retry)
    if (typeof window !== 'undefined') window.addEventListener('online', retry)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', retry)
      if (typeof window !== 'undefined') window.removeEventListener('online', retry)
    }
  }, [
    ready,
    viewMode,
    portfolioViewMode,
    activePortfolioId,
    ritualMode,
    syncPostClosePrices,
    retryWake,
  ])
}
