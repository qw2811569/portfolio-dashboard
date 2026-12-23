// @ts-check
import { isFixedFormatDailyReport } from './fixedClosingReport.js'

const PRELIMINARY_COPY = '📈 收盤快版 · 資料確認尚未完成'
const UNKNOWN_COPY = '確認狀態不明'
const CONFIRMED_COPY = '✅ 資料確認版已產出'
const CONFIRMED_BLOCKED_COPY = '✅ 資料確認版已產出 · 目前不能輸出 PDF'
const FIXED_PRELIMINARY_COPY = '固定格式收盤版 · 無 AI／無預測'
const FIXED_CONFIRMED_COPY = '固定格式確認版 · 無 AI／無預測'

/**
 * @param {{ analysisStage?: unknown, reportFormat?: unknown } | null | undefined} report
 * @param {{ canExportPdf?: boolean | null, exportBlockReason?: unknown }} [options]
 * @returns {string}
 */
export function buildInlineConfirmationStatus(report, options = {}) {
  const stage = String(report?.analysisStage || '').trim()
  if (isFixedFormatDailyReport(report)) {
    return stage === 't1-confirmed' ? FIXED_CONFIRMED_COPY : FIXED_PRELIMINARY_COPY
  }
  if (stage === 't1-confirmed') {
    const hasExportBlockReason = String(options.exportBlockReason || '').trim().length > 0
    if (options.canExportPdf === false || hasExportBlockReason) return CONFIRMED_BLOCKED_COPY
    return CONFIRMED_COPY
  }
  if (stage === 't0-preliminary') return PRELIMINARY_COPY
  return UNKNOWN_COPY
}
