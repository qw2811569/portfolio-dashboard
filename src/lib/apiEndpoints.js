export const API_ENDPOINTS = Object.freeze({
  ANALYZE: '/api/analyze',
  ANALYZE_STREAM: '/api/analyze?stream=1',
  ANALYST_REPORTS: '/api/analyst-reports',
  BRAIN: '/api/brain',
  CLOSE_PRICE: '/api/close-price',
  DAILY_SNAPSHOT_STATUS: '/api/daily-snapshot-status',
  EVENT_CALENDAR: '/api/event-calendar',
  EX_RIGHTS: '/api/ex-rights',
  FINMIND: '/api/finmind',
  GEMINI_RESEARCH: '/api/gemini-research',
  HOLDINGS_PRICE_INDEX: '/api/holdings-price-index',
  MOPS_ANNOUNCEMENTS: '/api/mops-announcements',
  MOPS_REVENUE: '/api/mops-revenue',
  MORNING_NOTE: '/api/morning-note',
  NEWS_FEED: '/api/news-feed',
  PARSE: '/api/parse',
  PORTFOLIO_LISTS: '/api/portfolio-lists',
  RESEARCH: '/api/research',
  RESEARCH_EXTRACT: '/api/research-extract',
  SILENT_DROP_LOG_SUMMARY: '/api/silent-drop-log-summary',
  STATUS_DATASETS: '/api/status-datasets',
  TARGET_PRICES: '/api/target-prices',
  TELEMETRY: '/api/telemetry',
  TRACKED_STOCKS: '/api/tracked-stocks',
  TRADE_AUDIT: '/api/trade-audit',
  TRADE_UNDO: '/api/trade-undo',
  TWSE: '/api/twse',
  TWSE_ANNOUNCEMENT: '/api/twse-announcement',
  TWSE_INSTITUTIONAL: '/api/twse-institutional',
  VALUATION: '/api/valuation',
})

/**
 * @param {string | URL} path
 * @param {Record<string, string | number | boolean | null | undefined> | null} [params]
 * @param {string} [origin]
 */
export function buildApiUrl(path, params = null, origin = '') {
  const base =
    origin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
  const url = new URL(path, base)
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value == null || value === '') continue
      url.searchParams.set(key, String(value))
    }
  }
  return origin ? url.toString() : `${url.pathname}${url.search}${url.hash}`
}
