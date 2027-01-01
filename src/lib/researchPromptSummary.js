// @ts-check
import { FIXED_NO_AI_COPY, isFixedFormatDailyReport } from './fixedClosingReport.js'
import { summarizeFixedMarketNote } from './fixedMarketNote.js'
import { readReportTodayPnl } from './dailyPnlAggregate.js'
import { parseFormattedNumber } from './numericUtils.js'

export const UNKNOWN_RESEARCH_PNL_LABEL = '損益未知'

/**
 * @param {unknown} value
 * @returns {string}
 */
export function formatResearchPredictionDirection(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  if (normalized === 'up') return '漲'
  if (normalized === 'down') return '跌'
  if (normalized === 'neutral' || normalized === 'flat') return '中性'
  return '方向未知'
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function formatResearchHistoryPnl(value) {
  const pnl = parseFormattedNumber(value)
  if (pnl == null) return UNKNOWN_RESEARCH_PNL_LABEL
  return `損益${pnl >= 0 ? '+' : ''}${pnl}`
}

/**
 * @param {unknown[]} events
 * @param {{ limit?: number }} [options]
 * @returns {string}
 */
export function buildResearchEventPromptSummary(events = [], { limit = 15 } = {}) {
  return (Array.isArray(events) ? events : [])
    .slice(0, limit)
    .map((event) => {
      const date = String(event?.date || '').trim() || '日期未知'
      const title = String(event?.title || '').trim() || '未命名事件'
      const direction = formatResearchPredictionDirection(event?.pred ?? event?.prediction)
      const actualNote = String(event?.actualNote || '').trim()
      return `[${event?.correct === true ? '✓' : event?.correct === false ? '✗' : '⏳'}] ${date} ${title} 預測${direction}${actualNote ? ` ${actualNote}` : ''}`
    })
    .join('\n')
}

/**
 * @param {unknown[]} history
 * @param {{ limit?: number }} [options]
 * @returns {string}
 */
export function buildResearchHistoryPromptSummary(history = [], { limit = 5 } = {}) {
  return (Array.isArray(history) ? history : [])
    .slice(0, limit)
    .map((report) => {
      const date = String(report?.date || '').trim() || '日期未知'
      const todayPnl = readReportTodayPnl(report, { fallbackTotal: report?.pnl })
      const pnlBase = formatResearchHistoryPnl(todayPnl.totalTodayPnl)
      const pnlSuffix =
        todayPnl.totalTodayPnl == null
          ? todayPnl.isUnavailable
            ? todayPnl.coverageSuffix
            : ''
          : todayPnl.coverageSuffix
      const pnl = `${pnlBase}${pnlSuffix}`
      if (isFixedFormatDailyReport(report)) {
        const fixedSummary =
          String(report?.summary || '').trim() ||
          summarizeFixedMarketNote(report?.fixedMarketNote).summary
        return `${date}（${FIXED_NO_AI_COPY}） ${pnl}${fixedSummary ? ` ${fixedSummary.slice(0, 200)}` : ''}`
      }
      const insight = report?.aiInsight ? `${String(report.aiInsight).slice(0, 200)}...` : ''
      return `${date} ${pnl}${insight ? ` ${insight}` : ''}`
    })
    .join('\n---\n')
}
