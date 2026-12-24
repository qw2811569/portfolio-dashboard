// @ts-check
import { useCallback } from 'react'
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { formatTaipeiDate } from '../lib/datetime.js'
import { parseFormattedNumber } from '../lib/numericUtils.js'
import {
  LOCAL_STORAGE_FULL_MESSAGE,
  deleteMeWatchlistCode,
  isHostSyncedPortfolio,
  mergeAndSaveMeLists,
  readMeLists,
  renameMeWatchlistCode,
  stampMeWatchlistCode,
} from '../lib/portfolioListsLocal.js'
import { nextStamp } from '../lib/portfolioListsMerge.js'
import { savePortfolioDataSync } from '../lib/portfolioUtils.js'
import { normalizeToneKey } from '../lib/toneResolver.js'
import { broadcastWatchlistSync, readStoredWatchlist } from '../lib/watchlistSync.js'
import {
  normalizeWatchlist,
  normalizeWatchlistAsOf,
  validateWatchlistDraft,
} from '../lib/watchlistUtils.js'

const DUPLICATE_WATCHLIST_ERROR = '清單裡已經有這一檔'

function buildNextWatchlistItem({ draft, validated, editingCode, current, stamp }) {
  const { code, name, currentPrice, entryPrice } = validated
  const today = formatTaipeiDate(new Date())
  const sourceCode = String(editingCode || code).trim()
  const sourceItem = current.find((item) => item.code === sourceCode) || null
  const destinationItem = current.find((item) => item.code === code) || null
  const comparisonItem = editingCode ? sourceItem : destinationItem
  const savedAsOf =
    normalizeWatchlistAsOf(draft?.manualAsOf) ||
    normalizeWatchlistAsOf(draft?.asOf) ||
    comparisonItem?.asOf ||
    null
  const nextCurrentPrice = currentPrice > 0 ? currentPrice : 0
  const currentPriceChanged =
    !comparisonItem || parseFormattedNumber(comparisonItem.currentPrice) !== nextCurrentPrice

  return {
    code,
    name,
    type: draft?.type,
    entryPrice: entryPrice > 0 ? entryPrice : 0,
    currentPrice: nextCurrentPrice,
    asOf: nextCurrentPrice > 0 ? (currentPriceChanged ? today : savedAsOf || today) : null,
    status: String(draft?.status || '').trim(),
    catalyst: String(draft?.catalyst || '').trim(),
    scKey: normalizeToneKey(draft?.scKey, 'info'),
    note: String(draft?.note || '').trim(),
    createdAt:
      String(
        sourceItem?.createdAt || destinationItem?.createdAt || draft?.createdAt || ''
      ).trim() || stamp,
    updatedAt: stamp,
  }
}

/**
 * @param {{
 *   portfolioId?: string,
 *   setWatchlist?: (next: any[] | ((prev: any[]) => any[])) => void,
 * }} options
 */
export function useWatchlistActions({ portfolioId = '', setWatchlist = () => {} } = {}) {
  const normalizedPortfolioId = String(portfolioId || '').trim()

  const upsertWatchlist = useCallback(
    (draft, editingCode = null) => {
      const validated = validateWatchlistDraft(draft)
      if (!validated.ok) return false

      const { code } = validated
      const normalizedEditingCode = editingCode ? String(editingCode).trim() : null
      const isRename = Boolean(normalizedEditingCode && normalizedEditingCode !== code)
      const isAdd = !normalizedEditingCode

      if (!normalizedPortfolioId) return false

      // Read CURRENT storage (not React state) so another tab's add is caught before
      // writing, and keep all storage side effects outside React's replayable updater (B9).
      const isMe = isHostSyncedPortfolio(normalizedPortfolioId)
      const current = normalizeWatchlist(
        isMe ? readMeLists().watchlist : readStoredWatchlist(normalizedPortfolioId)
      )
      const existingItem = current.find((item) => item.code === code) || null

      if ((isAdd || isRename) && existingItem) {
        return {
          ok: false,
          duplicate: true,
          existingItem,
          error: DUPLICATE_WATCHLIST_ERROR,
        }
      }

      const sourceItem = normalizedEditingCode
        ? current.find((item) => item.code === normalizedEditingCode) || null
        : existingItem
      const stamp = isMe
        ? stampMeWatchlistCode(code, sourceItem?.updatedAt)
        : nextStamp(Date.now(), sourceItem?.updatedAt)
      const nextItem = buildNextWatchlistItem({
        draft,
        validated,
        editingCode: normalizedEditingCode,
        current,
        stamp,
      })

      if (isMe) {
        const [canonicalItem] = normalizeWatchlist([nextItem])
        if (isRename) {
          const res = renameMeWatchlistCode(normalizedEditingCode, canonicalItem)
          if (!res.written) {
            return { ok: false, storageFailed: true, error: LOCAL_STORAGE_FULL_MESSAGE }
          }
          broadcastWatchlistSync({ portfolioId: normalizedPortfolioId, watchlist: res.watchlist })
          setWatchlist(res.watchlist)
          return true
        }
        const res = mergeAndSaveMeLists({ watchlist: [canonicalItem] }, { immediateSync: true })
        if (!res.written) {
          return { ok: false, storageFailed: true, error: LOCAL_STORAGE_FULL_MESSAGE }
        }
        broadcastWatchlistSync({
          portfolioId: normalizedPortfolioId,
          watchlist: res.lists.watchlist,
        })
        setWatchlist(res.lists.watchlist)
        return true
      }

      // B1: non-`me` portfolios keep full-overwrite storage so deletes/renames stick.
      const filtered = current.filter(
        (item) => item.code !== normalizedEditingCode && item.code !== code
      )
      const nextRows = normalizeWatchlist([...filtered, nextItem])
      const res = savePortfolioDataSync(
        normalizedPortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.watchlist,
        nextRows
      )
      if (!res.saved) {
        return { ok: false, storageFailed: true, error: LOCAL_STORAGE_FULL_MESSAGE }
      }
      setWatchlist(nextRows)
      return true
    },
    [normalizedPortfolioId, setWatchlist]
  )

  const removeWatchlist = useCallback(
    (code) => {
      const normalizedCode = String(code || '').trim()
      if (!normalizedCode || !normalizedPortfolioId) return false

      if (isHostSyncedPortfolio(normalizedPortfolioId)) {
        const res = deleteMeWatchlistCode(normalizedCode)
        if (!res.written) {
          return { ok: false, storageFailed: true, error: LOCAL_STORAGE_FULL_MESSAGE }
        }
        broadcastWatchlistSync({ portfolioId: normalizedPortfolioId, watchlist: res.watchlist })
        setWatchlist(res.watchlist)
        return true
      }
      const current = normalizeWatchlist(readStoredWatchlist(normalizedPortfolioId))
      const nextRows = normalizeWatchlist(current.filter((item) => item.code !== normalizedCode))
      const res = savePortfolioDataSync(
        normalizedPortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.watchlist,
        nextRows
      )
      if (!res.saved) {
        return { ok: false, storageFailed: true, error: LOCAL_STORAGE_FULL_MESSAGE }
      }
      setWatchlist(nextRows)
      return true
    },
    [normalizedPortfolioId, setWatchlist]
  )

  return {
    upsertWatchlist,
    removeWatchlist,
  }
}
