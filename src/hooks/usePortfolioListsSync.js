// @ts-check
import { useCallback, useEffect, useRef } from 'react'
import { OWNER_PORTFOLIO_ID, PORTFOLIO_VIEW_MODE } from '../constants.js'
import { readFieldOutcome } from '../lib/portfolioReadings.js'
import {
  broadcastThesesSync,
  computeMeListsPendingCount,
  isHostSyncedPortfolio,
  subscribeMeLocalListsChanged,
} from '../lib/portfolioListsLocal.js'
import {
  registerPortfolioListsCancelHandler,
  registerPortfolioListsSyncTrigger,
  setPortfolioListsSyncState,
  syncMePortfolioListsOnce,
} from '../lib/portfolioListsSync.js'
import { broadcastWatchlistSync } from '../lib/watchlistSync.js'

const LISTS_SYNC_DEBOUNCE_MS = 1_000

/**
 * Runtime hook coordinating host sync for owner (`me`) watchlist, tradeLog, and theses.
 * - Non-`me` portfolios: zero requests, sets `isLocalOnly: true`.
 * - Triggers: ready/open, focus/visibilitychange, online, immediate on save/delete,
 *   and 1s debounce for passive local writes.
 * - Reply path updates watchlist, theses (via broadcast), and tradeLog
 *   (via readingsOwner `projectionKind: 'external'` so Dashboard stays consistent).
 *
 * @param {{
 *   ready?: boolean,
 *   viewMode?: string,
 *   activePortfolioId?: string,
 *   activePortfolioIdRef?: { current: string },
 *   isBackupImportPaused?: () => boolean,
 *   readingsOwner?: any,
 *   setWatchlist?: (next: any[]) => void,
 *   setTradeLog?: (next: any[]) => void,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function usePortfolioListsSync({
  ready = false,
  viewMode = PORTFOLIO_VIEW_MODE,
  activePortfolioId = OWNER_PORTFOLIO_ID,
  activePortfolioIdRef = { current: activePortfolioId },
  isBackupImportPaused = () => false,
  readingsOwner = null,
  setWatchlist = () => {},
  setTradeLog = () => {},
  fetchImpl = globalThis.fetch,
}) {
  const debounceTimerRef = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null))
  const isOwnerActive =
    ready && viewMode === PORTFOLIO_VIEW_MODE && isHostSyncedPortfolio(activePortfolioId)

  const applyMergedLists = useCallback(
    async (merged) => {
      if (activePortfolioIdRef.current !== OWNER_PORTFOLIO_ID) return
      if (Array.isArray(merged?.watchlist)) {
        setWatchlist(merged.watchlist)
        broadcastWatchlistSync({ portfolioId: OWNER_PORTFOLIO_ID, watchlist: merged.watchlist })
      }
      broadcastThesesSync(OWNER_PORTFOLIO_ID)

      if (readingsOwner) {
        const token = readingsOwner.begin(OWNER_PORTFOLIO_ID, ['tradeLog'], {
          foreground: true,
          activatePortfolio: false,
          reason: 'host-lists-sync',
        })
        const outcome = await readFieldOutcome({
          portfolioId: OWNER_PORTFOLIO_ID,
          field: 'tradeLog',
        })
        if (readingsOwner.settle(token, { tradeLog: outcome }, { projectionKind: 'external' })) {
          if (
            activePortfolioIdRef.current === OWNER_PORTFOLIO_ID &&
            outcome.status === 'confirmed'
          ) {
            setTradeLog(readingsOwner.getPortfolio(OWNER_PORTFOLIO_ID).legacy.tradeLog)
          }
        }
      } else if (Array.isArray(merged?.tradeLog)) {
        setTradeLog(merged.tradeLog)
      }
    },
    [activePortfolioIdRef, readingsOwner, setTradeLog, setWatchlist]
  )

  const triggerSync = useCallback(
    ({ immediate = false } = {}) => {
      if (!isOwnerActive) return
      if (debounceTimerRef.current != null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      const run = () => {
        void syncMePortfolioListsOnce({
          fetchImpl,
          getActivePortfolioId: () => activePortfolioIdRef.current,
          isPaused: isBackupImportPaused,
          applyMergedLists,
        })
      }
      if (immediate) {
        run()
        return
      }
      setPortfolioListsSyncState({
        pendingCount: computeMeListsPendingCount(),
        isLocalOnly: false,
        portfolioId: OWNER_PORTFOLIO_ID,
      })
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null
        run()
      }, LISTS_SYNC_DEBOUNCE_MS)
    },
    [activePortfolioIdRef, applyMergedLists, fetchImpl, isBackupImportPaused, isOwnerActive]
  )

  useEffect(() => {
    if (!ready || viewMode !== PORTFOLIO_VIEW_MODE) return undefined

    if (!isHostSyncedPortfolio(activePortfolioId)) {
      if (debounceTimerRef.current != null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      registerPortfolioListsSyncTrigger(null)
      setPortfolioListsSyncState({
        status: 'idle',
        pendingCount: 0,
        isLocalOnly: true,
        portfolioId: String(activePortfolioId || '').trim(),
      })
      return undefined
    }

    registerPortfolioListsSyncTrigger(triggerSync)
    registerPortfolioListsCancelHandler(() => {
      if (debounceTimerRef.current != null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    })
    setPortfolioListsSyncState({
      isLocalOnly: false,
      portfolioId: OWNER_PORTFOLIO_ID,
      pendingCount: computeMeListsPendingCount(),
    })

    // Sync immediately on open / entering `me` (covers B-T8: pre-existing localStorage edits).
    triggerSync({ immediate: true })

    const unsubscribeLocal = subscribeMeLocalListsChanged(({ immediate }) => {
      triggerSync({ immediate })
    })

    const handleOnline = () => triggerSync({ immediate: true })
    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      triggerSync({ immediate: true })
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline)
      window.addEventListener('focus', handleResume)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResume)
    }

    return () => {
      unsubscribeLocal()
      registerPortfolioListsSyncTrigger(null)
      registerPortfolioListsCancelHandler(null)
      if (debounceTimerRef.current != null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline)
        window.removeEventListener('focus', handleResume)
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResume)
      }
    }
  }, [activePortfolioId, ready, triggerSync, viewMode])
}
