import { useCallback } from 'react'
import { formatTaipeiDate } from '../lib/datetime.js'
import { normalizeToneKey } from '../lib/toneResolver.js'
import { normalizeWatchlist, normalizeWatchlistAsOf } from '../lib/watchlistUtils.js'

/** @param {{ setWatchlist?: (next: any[] | ((prev: any[]) => any[])) => void }} options */
export function useWatchlistActions({ setWatchlist = () => {} }) {
  const upsertWatchlist = useCallback(
    (draft, editingCode = null) => {
      const code = String(draft?.code || '').trim()
      const name = String(draft?.name || '').trim()
      if (!code || !name) return false

      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const currentPrice = parseFloat(draft?.currentPrice ?? draft?.price) || 0
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const entryPrice = parseFloat(draft?.entryPrice ?? draft?.target) || 0
      const now = new Date().toISOString()
      const today = formatTaipeiDate(new Date())

      setWatchlist((prev) => {
        const current = normalizeWatchlist(prev)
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
          !comparisonItem || Number(comparisonItem.currentPrice) !== nextCurrentPrice
        const nextItem = {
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
          // On a code collision, the destination identity already existed. Preserve
          // its creation time while the edited draft explicitly wins all user fields.
          createdAt:
            String(
              destinationItem?.createdAt || sourceItem?.createdAt || draft?.createdAt || ''
            ).trim() || now,
          updatedAt: now,
        }
        const nextRows = current.filter(
          (item) => item.code !== sourceCode && item.code !== nextItem.code
        )
        return normalizeWatchlist([...nextRows, nextItem])
      })
      return true
    },
    [setWatchlist]
  )

  const removeWatchlist = useCallback(
    (code) => {
      setWatchlist((prev) => normalizeWatchlist((prev || []).filter((item) => item.code !== code)))
    },
    [setWatchlist]
  )

  return {
    upsertWatchlist,
    removeWatchlist,
  }
}
