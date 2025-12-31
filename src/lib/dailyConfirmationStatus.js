// @ts-check
const PRELIMINARY_COPY = '📈 收盤快版 · 資料確認尚未完成'
const UNKNOWN_COPY = '確認狀態不明'
const CONFIRMED_COPY = '✅ 資料確認版已產出'
const CONFIRMED_BLOCKED_COPY = '✅ 資料確認版已產出 · 目前不能輸出 PDF'

/**
 * @param {{ analysisStage?: unknown } | null | undefined} report
 * @param {{ canExportPdf?: boolean | null, exportBlockReason?: unknown }} [options]
 * @returns {string}
 */
export function buildInlineConfirmationStatus(report, options = {}) {
  const stage = String(report?.analysisStage || '').trim()
  if (stage === 't1-confirmed') {
    const hasExportBlockReason = String(options.exportBlockReason || '').trim().length > 0
    if (options.canExportPdf === false || hasExportBlockReason) return CONFIRMED_BLOCKED_COPY
    return CONFIRMED_COPY
  }
  if (stage === 't0-preliminary') return PRELIMINARY_COPY
  return UNKNOWN_COPY
}
