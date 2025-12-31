import { useEffect, useRef } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { normalizeDataError } from '../lib/dataError.js'
import {
  TRACKED_STOCKS_SYNC_DEBOUNCE_MS,
  collectTrackedStocksFromHoldings,
  shouldSkipTrackedStocksSync,
  readTrackedStocksSyncState,
  writeTrackedStocksSyncState,
} from '../lib/trackedStocksSync.js'

export function useTrackedStocksSync({
  activePortfolioId,
  holdings,
  enabled = true,
  fetchImpl = fetch,
  debounceMs = TRACKED_STOCKS_SYNC_DEBOUNCE_MS,
  onStateChange = null,
}) {
  const syncedSignatureRef = useRef('')
  const skipSync = shouldSkipTrackedStocksSync(activePortfolioId)
  const requestSignature = JSON.stringify({
    portfolioId: String(activePortfolioId || '').trim(),
    trackedStocks: collectTrackedStocksFromHoldings(holdings),
  })

  useEffect(() => {
    const { portfolioId, trackedStocks } = JSON.parse(requestSignature)
    if (
      skipSync ||
      !enabled ||
      !portfolioId ||
      trackedStocks.length === 0 ||
      typeof fetchImpl !== 'function'
    ) {
      return
    }

    if (requestSignature === syncedSignatureRef.current) return

    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        if (controller.signal.aborted || shouldSkipTrackedStocksSync(portfolioId)) return
        const previousState = /**
         * @type {{
         *   portfolioId: string,
         *   status?: string,
         *   lastAttemptAt?: string,
         *   lastSyncedAt?: string,
         *   totalTracked?: number,
         *   source?: string,
         *   lastError?: string,
         *   errorStatus?: any,
         * }}
         */ (readTrackedStocksSyncState(portfolioId) || { portfolioId })
        const attemptAt = new Date().toISOString()

        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          const response = await fetchImpl(API_ENDPOINTS.TRACKED_STOCKS, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              portfolioId,
              pid: portfolioId,
              stocks: trackedStocks,
            }),
            signal: controller.signal,
          })
          const payload = await response.json().catch(() => ({}))

          if (!response.ok) {
            const error = /** @type {Error & { status?: number }} */ (
              new Error(payload?.error || `tracked stocks sync failed (${response.status})`)
            )
            error.status = response.status
            throw error
          }

          if (controller.signal.aborted || shouldSkipTrackedStocksSync(portfolioId)) return

          const nextState = writeTrackedStocksSyncState(portfolioId, {
            portfolioId,
            status: 'fresh',
            lastAttemptAt: attemptAt,
            lastSyncedAt: payload?.lastSyncedAt || attemptAt,
            totalTracked: Number(payload?.totalTracked) || trackedStocks.length,
            source: 'live-sync',
            lastError: '',
          })

          syncedSignatureRef.current = requestSignature
          if (typeof onStateChange === 'function') onStateChange(nextState)
        } catch (error) {
          if (
            controller.signal.aborted ||
            shouldSkipTrackedStocksSync(portfolioId) ||
            error?.name === 'AbortError'
          )
            return
          const normalizedError = normalizeDataError(error, { resource: 'tracked-stocks' })

          const nextState = writeTrackedStocksSyncState(portfolioId, {
            ...previousState,
            portfolioId,
            status: 'failed',
            lastAttemptAt: attemptAt,
            lastSyncedAt: previousState?.lastSyncedAt || null,
            // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
            totalTracked: Math.max(Number(previousState?.totalTracked) || 0, trackedStocks.length),
            source: previousState?.source || 'live-sync',
            lastError: normalizedError?.message || 'tracked stocks sync failed',
            errorStatus: normalizedError?.status || null,
          })

          if (typeof onStateChange === 'function') onStateChange(nextState)
        }
      },
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      Math.max(0, Number(debounceMs) || 0)
    )

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [debounceMs, enabled, fetchImpl, skipSync, onStateChange, requestSignature])
}
