// @ts-check
import { createElement as h } from 'react'
import { FIXED_NO_AI_COPY } from '../../lib/fixedClosingReport.js'
import { buildDailyStageMeta } from '../../lib/dailyReportHelpers.js'
import { buildInlineConfirmationStatus } from '../../lib/dailyConfirmationStatus.js'
import { formatAsOfMonthDay } from '../../lib/asOfPresentation.js'
import { resolvePdfExportErrorMessage } from '../../lib/dailyPrintPayload.js'
import { FixedMarketNoteBlocks } from './FixedMarketNoteBlocks.jsx'

/**
 * Closing analysis view for fixed-format (`reportFormat === 'fixed'`) reports.
 * Reuses Batch A's `FixedMarketNoteBlocks` and keeps the manual AI trigger with
 * honest inline feedback when no AI key is configured.
 *
 * @param {{
 *   report: any,
 *   viewMode?: string,
 *   archive?: Array<any>,
 *   selectedArchiveDate?: string,
 *   onSelectArchiveDate?: (date: string) => void,
 *   historyAction?: any,
 *   onExportPdf?: (ev?: any) => void,
 *   canExportPdf?: boolean,
 *   pdfExportStatus?: string,
 *   pdfExportReason?: string | null,
 *   pdfBlockedUrl?: string | null,
 *   benchmarkPending?: boolean,
 *   printGateBenchmarkStatus?: string,
 *   onRunAnalysis?: () => void,
 *   canRunAnalysis?: boolean,
 *   analyzing?: boolean,
 *   manualAiNotice?: string,
 *   stateToggle?: any,
 * }} props
 */
export function FixedClosingReportView({
  report,
  viewMode = 'retail',
  archive = [],
  selectedArchiveDate = '',
  onSelectArchiveDate,
  historyAction = null,
  onExportPdf,
  canExportPdf = false,
  pdfExportStatus = 'idle',
  pdfExportReason = null,
  pdfBlockedUrl = null,
  benchmarkPending = false,
  printGateBenchmarkStatus = 'idle',
  onRunAnalysis,
  canRunAnalysis = true,
  analyzing = false,
  manualAiNotice = '',
  stateToggle = null,
}) {
  const note = report?.fixedMarketNote || null
  const dataDate = String(note?.dataDate || report?.marketDate || report?.date || '').trim()
  const dataMd = formatAsOfMonthDay(dataDate) || dataDate
  const stageMeta = buildDailyStageMeta(report)
  const confirmationStatus = buildInlineConfirmationStatus(report, { canExportPdf })
  const stageBadgeClass =
    report?.analysisStage === 't1-confirmed'
      ? 'fixed-closing-badge is-confirmed'
      : 'fixed-closing-badge is-preliminary'
  const showManualAiButton = typeof onRunAnalysis === 'function'

  return h(
    'section',
    {
      className: 'fixed-closing-view',
      'data-testid': 'fixed-closing-report-view',
    },
    stateToggle,
    h(
      'header',
      { className: 'fixed-closing-header' },
      h(
        'div',
        { className: 'fixed-closing-badges' },
        h('span', { className: 'fixed-closing-badge is-fixed' }, FIXED_NO_AI_COPY),
        h('span', { className: stageBadgeClass }, confirmationStatus)
      ),
      h(
        'h2',
        { className: 'serif fixed-closing-title' },
        dataMd ? `${dataMd} 收盤分析` : '收盤分析'
      ),
      h('p', { className: 'fixed-closing-meta' }, stageMeta.summary),
      report?.time ? h('p', { className: 'fixed-closing-meta' }, `產生時間：${report.time}`) : null
    ),
    note
      ? h(FixedMarketNoteBlocks, {
          note,
          viewMode,
          testId: 'fixed-closing-blocks',
        })
      : h(
          'p',
          { className: 'fixed-closing-empty', role: 'note' },
          '這份固定格式報告缺少區塊內容。'
        ),
    h(
      'div',
      { className: 'fixed-closing-actions' },
      canExportPdf && typeof onExportPdf === 'function'
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn ghost',
              'data-testid': 'daily-pdf-export-button',
              'data-benchmark-gate': printGateBenchmarkStatus,
              disabled: pdfExportStatus === 'writing' || benchmarkPending,
              'aria-disabled':
                pdfExportStatus === 'writing' || benchmarkPending ? 'true' : undefined,
              title: benchmarkPending ? '正在載入大盤比較資料…' : '在新分頁開啟列印頁存為 PDF',
              onClick: pdfExportStatus === 'writing' || benchmarkPending ? undefined : onExportPdf,
            },
            benchmarkPending
              ? '大盤比較載入中…'
              : pdfExportStatus === 'writing'
                ? '產生 PDF 中…'
                : '輸出 PDF'
          )
        : null,
      historyAction,
      showManualAiButton
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn ghost',
              'data-testid': 'daily-manual-ai-button',
              disabled: !canRunAnalysis || analyzing,
              onClick: onRunAnalysis,
            },
            analyzing ? '執行 AI 分析中…' : '手動用 AI 分析'
          )
        : null
    ),
    manualAiNotice
      ? h(
          'p',
          {
            role: 'alert',
            className: 'fixed-closing-notice',
            'data-testid': 'daily-manual-ai-notice',
          },
          manualAiNotice
        )
      : null,
    pdfExportStatus === 'error' && pdfExportReason
      ? h(
          'p',
          {
            role: 'alert',
            className: 'fixed-closing-notice',
            'data-testid': 'daily-pdf-export-error',
          },
          resolvePdfExportErrorMessage(pdfExportReason),
          pdfExportReason === 'popup-blocked' && pdfBlockedUrl
            ? h(
                'a',
                {
                  href: pdfBlockedUrl,
                  className: 'daily-pdf-blocked-link',
                  'data-testid': 'daily-pdf-blocked-link',
                },
                '直接開啟列印頁'
              )
            : null
        )
      : null,
    Array.isArray(archive) && archive.length > 0 && typeof onSelectArchiveDate === 'function'
      ? h(
          'nav',
          { className: 'fixed-closing-archive', 'aria-label': '分析歷史日期' },
          h('div', { className: 'caps fixed-closing-archive-label' }, '分析歷史'),
          h(
            'div',
            { className: 'fixed-closing-archive-list' },
            archive.slice(0, 14).map((item) => {
              const dateKey = String(item?.date || '').trim()
              const active = dateKey && dateKey === selectedArchiveDate
              return h(
                'button',
                {
                  key: item?.id || dateKey,
                  type: 'button',
                  className: active ? 'btn active' : 'btn ghost',
                  onClick: () => onSelectArchiveDate(dateKey),
                },
                dateKey.slice(5) || dateKey
              )
            })
          )
        )
      : null
  )
}

export default FixedClosingReportView
