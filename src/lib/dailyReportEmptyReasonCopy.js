// @ts-check

/** The daily-report presentation authority; no raw reason leaves this module. */
export const DAILY_REPORT_EMPTY_REASON_COPY = Object.freeze({
  'stale-report': '最新完整日報日期未確認；未採用為本日損益',
  'no-report': '尚無完整交易日報；本日損益先不判斷順逆風',
  zeroHistory: '建立持倉成本後，收盤損益會從完整交易日接上',
  unknown: '日報狀態未確認；本日損益暫不判斷',
})

/**
 * @param {{ dailyReportEmptyReason?: unknown, dailyReportFreshness?: any,
 *   isToday: boolean, hasReport: boolean, hasCostBasis: boolean, staleReportMonthDay?: string | null }} input
 * A null/empty reason means no declared exclusion (legacy callers). Unknown
 * non-empty reasons abstain, even when a caller supplies a numeric summary.
 */
export function getDailyReportEmptyReasonCopy({
  dailyReportEmptyReason,
  dailyReportFreshness,
  isToday,
  hasReport,
  hasCostBasis,
  staleReportMonthDay = null,
}) {
  if (!isToday || hasReport) return null
  const explicit =
    typeof dailyReportEmptyReason === 'string'
      ? dailyReportEmptyReason.trim()
      : dailyReportEmptyReason
  const raw = explicit == null || explicit === '' ? dailyReportFreshness?.emptyReason : explicit
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return null
  const reason = typeof raw === 'string' ? raw.trim() : null
  const waiting = {
    prefix: '本日損益，',
    accent: '待估',
    suffix: '暫不判斷。',
    subline: DAILY_REPORT_EMPTY_REASON_COPY.unknown,
    value: '—',
    asOf: null,
  }
  if (reason === 'no-report') {
    return {
      ...waiting,
      prefix: hasCostBasis ? '尚無收盤資料，' : '尚無歷史資料，',
      accent: hasCostBasis ? '等待' : '先建立',
      suffix: hasCostBasis ? '完整日報。' : '持倉紀錄。',
      subline: hasCostBasis
        ? DAILY_REPORT_EMPTY_REASON_COPY['no-report']
        : DAILY_REPORT_EMPTY_REASON_COPY.zeroHistory,
      value: '尚無收盤',
    }
  }
  if (reason !== 'stale-report') return waiting
  const date = dailyReportFreshness?.staleReportTradingDay
  const monthDay = staleReportMonthDay
  const rawLag = dailyReportFreshness?.staleReportTradingDayLag
  const lag = typeof rawLag === 'number' && Number.isInteger(rawLag) && rawLag >= 0 ? rawLag : null
  return {
    ...waiting,
    subline: monthDay
      ? `最新完整日報停在 ${monthDay}${lag != null ? `（${lag} 個交易日前）` : ''}；未採用為本日損益`
      : DAILY_REPORT_EMPTY_REASON_COPY['stale-report'],
    asOf: { resolvedTradingDay: monthDay ? date : null, isFallback: true, tradingDayLag: lag },
  }
}
