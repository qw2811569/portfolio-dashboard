// Overview headline — OVERVIEW LOCK contract 5,
// docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md.
//
// Only actionable inputs: pending events first, then duplicate holdings, otherwise null so that
// OverviewHeader renders no headline. It never reads a portfolio's today return: each portfolio's
// todayRetPct projects today's quantities back to yesterday (#1099), and without a same-day comparable
// basis there is no cross-portfolio verdict to print. The compare strip that used to feed this headline
// was retired with it.
export function buildOverviewDashboardHeadline({
  duplicateHoldingsCount = 0,
  pendingItemsCount = 0,
} = {}) {
  if (pendingItemsCount > 0) {
    return {
      headline: `跨組合還有 ${pendingItemsCount} 件事件排隊 · 先看哪組需要先打開`,
      tone: 'watch',
    }
  }

  if (duplicateHoldingsCount > 0) {
    return {
      headline: `${duplicateHoldingsCount} 檔重複部位疊在一起 · 可以先看投資理由有沒有說同一件事`,
      tone: 'watch',
    }
  }

  return null
}
