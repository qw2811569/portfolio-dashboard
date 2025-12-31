export const CHIPS_NAV_LABEL = '籌碼'

function formatUrgentBadge(urgentCount) {
  if (!urgentCount || urgentCount <= 0) return ''
  const displayCount = urgentCount > 99 ? '99+' : String(urgentCount)
  return ` · ${displayCount}`
}

/**
 * The badge also rides as its OWN field, not only baked into `label`. The
 * Header shortens labels for narrow screens through a key→label map, and that
 * map overwrote the whole string — so a badge that existed in the builder never
 * reached the rendered DOM (Codex UI review R2). Carrying it separately lets the
 * shortener compose instead of replace.
 *
 * Badges are PER-DESTINATION. `urgentCount` used to be the sum of holding
 * alerts and today's pending events, and the whole sum rode on 情報 — a page
 * neither half belongs to. Once 事件追蹤 got its own tab (D5) the mismatch became
 * a visible wrong signpost: the number told you to go somewhere the items are
 * not (Codex UI review). Each count now rides the tab that owns it.
 */
export function buildPortfolioTabs({
  holdingAlertCount = 0,
  pendingEventsTodayCount = 0,
  analyzing = false,
  researching = false,
} = {}) {
  const holdingBadge = formatUrgentBadge(holdingAlertCount)
  const eventBadge = formatUrgentBadge(pendingEventsTodayCount)
  return [
    { k: 'dashboard', label: '看板' },
    { k: 'holdings', label: `持倉${holdingBadge}`, badge: holdingBadge },
    { k: 'daily', label: analyzing ? '分析中...' : '收盤分析' },
    // 2026-06-10 Claude Design chat5: 研究 → 籌碼. The panel key stays
    // 'research' for compat (rename in PR2); only the label is swapped here.
    { k: 'research', label: CHIPS_NAV_LABEL },
    { k: 'news', label: '情報' },
    // 2026-08-30 owner decision D5: 觀察股 / 事件追蹤 拿回自己的分頁。在此之前
    // 它們有面板但沒有 tab，只能從情報裡面進去，而導覽會把高亮借給情報——
    // 使用者人在觀察股，導覽說他在情報。
    { k: 'watchlist', label: '觀察股' },
    { k: 'events', label: `事件追蹤${eventBadge}`, badge: eventBadge },
    { k: 'trade', label: '上傳成交' },
    { k: 'log', label: '交易日誌' },
  ]
}
