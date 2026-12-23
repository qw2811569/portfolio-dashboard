// @ts-check
import { useEffect, useRef } from 'react'
import { readHoldingsSyncMeta } from '../lib/holdingsSync.js'
import { isSeedFallbackHoldings, isUnverifiedBuiltInHoldings } from '../lib/portfolioUtils.js'

// Holdings perf Item 5 (Codex R1 + Qwen R3 reconciled): defer the auto-events
// fan-out so dashboard first paint gets a clean tick before the network slots
// saturate. 1.5s idle timeout is short enough that the dashboard
// TodayInMarketsCard (which reads `newsEvents`) does not feel blank on cold
// visit, while still freeing the critical render path. A 5s guaranteed
// setTimeout fallback fires the fetch even when the tab is hidden (Qwen R3 #6
// — requestIdleCallback throttles in hidden tabs).
export const FETCH_AUTO_EVENTS_IDLE_TIMEOUT_MS = 1500
export const FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS = 5000

/**
 * @param {{
 *   ready: boolean,
 *   holdings: Array<{ code?: string | null }> | null | undefined,
 *   fetchAutoEvents: (codes: string[]) => any,
 *   activePortfolioId?: string | null,
 *   cloudSettled?: boolean,
 * }} args
 */
export function useDeferredAutoEventsFetch({
  ready,
  holdings,
  fetchAutoEvents,
  activePortfolioId = '',
  cloudSettled = true,
}) {
  const autoEventsFetchedKeyRef = useRef('')
  const prevPortfolioIdRef = useRef(activePortfolioId)
  const sawBuiltInListRef = useRef(false)

  useEffect(() => {
    if (prevPortfolioIdRef.current !== activePortfolioId) {
      prevPortfolioIdRef.current = activePortfolioId
      autoEventsFetchedKeyRef.current = ''
      sawBuiltInListRef.current = false
    }
    // A browser with nothing stored shows the built-in list until the cloud answers. Those stocks may
    // not be the user's any more, so ask for market-wide events only: their dividends and news would
    // otherwise be merged into the saved events and stay.
    if (isSeedFallbackHoldings(holdings)) sawBuiltInListRef.current = true
    const unverifiedBuiltIn = isUnverifiedBuiltInHoldings(
      activePortfolioId,
      holdings,
      activePortfolioId ? readHoldingsSyncMeta(activePortfolioId) : null
    )
    const waitingForCloud = unverifiedBuiltIn || (sawBuiltInListRef.current && !cloudSettled)
    const codes = (Array.isArray(holdings) && !waitingForCloud ? holdings : [])
      .map((h) => h?.code)
      .filter(Boolean)
      .sort()
    const holdingsKey = waitingForCloud ? 'market-wide' : codes.join(',')
    const portfolioKey = String(activePortfolioId ?? '')
    const fetchKey = holdingsKey ? `${portfolioKey}::${holdingsKey}` : ''
    if (!ready || !fetchKey || autoEventsFetchedKeyRef.current === fetchKey) {
      return undefined
    }

    let cancelled = false
    // Track fired state on the schedule object itself (Qwen R5) so the
    // idempotence guard survives any HMR / Strict Mode dev edge case
    // where two effect instances temporarily co-exist. In prod this is
    // identical to a closure-local; in dev it removes any ambiguity.
    const scheduleState = { fired: false }
    const runFetch = () => {
      if (cancelled || scheduleState.fired) return
      scheduleState.fired = true
      autoEventsFetchedKeyRef.current = fetchKey
      fetchAutoEvents(codes)
    }

    const win = typeof window !== 'undefined' ? window : null
    const idleHandle =
      win && typeof win.requestIdleCallback === 'function'
        ? win.requestIdleCallback(runFetch, {
            timeout: FETCH_AUTO_EVENTS_IDLE_TIMEOUT_MS,
          })
        : null
    // Guaranteed fallback (Qwen R3 #6): requestIdleCallback throttles in
    // hidden tabs and on aggressive mobile schedulers, so we always arm a
    // setTimeout that will fire within FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS
    // regardless of tab visibility. The fired-flag inside runFetch keeps the
    // fan-out idempotent if both handles settle in quick succession.
    const guaranteedTimer = setTimeout(runFetch, FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)

    return () => {
      cancelled = true
      if (idleHandle != null && win && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleHandle)
      }
      clearTimeout(guaranteedTimer)
    }
  }, [ready, holdings, fetchAutoEvents, activePortfolioId, cloudSettled])
}
