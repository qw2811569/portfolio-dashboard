// @ts-check
import { createElement as h, useSyncExternalStore } from 'react'
import { OWNER_PORTFOLIO_ID } from '../../constants.js'
import {
  getPortfolioListsSyncSnapshot,
  subscribePortfolioListsSync,
} from '../../lib/portfolioListsSync.js'
import { C } from '../../theme.js'

/**
 * Compute the exact status message for the host-synced lists banner below
 * Watchlist and Trade Log headers.
 * Never outputs「衝突」「版本」「同步失敗」. Returns `null` when synced.
 *
 * @param {{
 *   portfolioId?: string,
 *   isListEmpty?: boolean,
 *   snapshot?: ReturnType<typeof getPortfolioListsSyncSnapshot>,
 * }} params
 * @returns {string | null}
 */
export function resolveListsSyncNoticeText({
  portfolioId = '',
  isListEmpty = false,
  snapshot = getPortfolioListsSyncSnapshot(),
}) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return null
  if (pid !== OWNER_PORTFOLIO_ID) {
    return '這個投組的清單只存在這台裝置'
  }
  if (snapshot.status === 'loading' && isListEmpty && !snapshot.hasLoadedOnce) {
    return '正在讀主機上的清單…'
  }
  if (snapshot.status === 'error' && snapshot.errorKind === 'storage-full') {
    return '這台的儲存空間滿了，主機上的清單放不進來。先按「備份」存一份。不要清除這個網站的資料，別的投組只存在這裡。'
  }
  if (snapshot.status === 'error' && isListEmpty && !snapshot.hasLoadedOnce) {
    return '現在連不到主機，清單沒有不見，連上後會自己出現。'
  }
  if (snapshot.pendingCount > 0) {
    return `有 ${snapshot.pendingCount} 筆還沒存到主機，連上後會自動存。`
  }
  return null
}

/**
 * Returns true while `me` is still loading or unreachable on an empty local list,
 * so the Watchlist page suppresses「還沒有觀察股」.
 *
 * @param {string} [portfolioId]
 * @param {boolean} [isListEmpty]
 * @returns {boolean}
 */
export function useListsEmptySyncOverride(portfolioId = '', isListEmpty = false) {
  const snapshot = useSyncExternalStore(
    subscribePortfolioListsSync,
    getPortfolioListsSyncSnapshot,
    getPortfolioListsSyncSnapshot
  )
  const pid = String(portfolioId || '').trim()
  if (pid !== OWNER_PORTFOLIO_ID || !isListEmpty || snapshot.hasLoadedOnce) return false
  return snapshot.status === 'loading' || snapshot.status === 'error'
}

/**
 * Renders the single-line lists host-sync notice directly below page titles.
 * @param {{ portfolioId?: string, isListEmpty?: boolean }} props
 */
export function ListsSyncNotice({ portfolioId = '', isListEmpty = false }) {
  const snapshot = useSyncExternalStore(
    subscribePortfolioListsSync,
    getPortfolioListsSyncSnapshot,
    getPortfolioListsSyncSnapshot
  )
  const text = resolveListsSyncNoticeText({ portfolioId, isListEmpty, snapshot })
  if (!text) return null

  return h(
    'div',
    {
      'data-testid': 'lists-sync-notice',
      role: 'status',
      'aria-live': 'polite',
      style: {
        margin: '8px 0 12px',
        color: C.textSec,
      },
      className: 'text-xs',
    },
    text
  )
}
