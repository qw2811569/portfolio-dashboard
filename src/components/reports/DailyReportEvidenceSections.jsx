// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Button, Badge } from '../common'
import { resolvePdfExportErrorMessage } from '../../lib/dailyPrintPayload.js'
import { parseNonNegativeCount } from '../../lib/numericUtils.js'
import DailyArchiveTimeline from './DailyArchiveTimeline.jsx'
import { DailyReportSummary } from './DailyReportSummary.jsx'
import StockBreakdownSection from './StockBreakdownSection.jsx'
import { HoldingsChanges, AnomaliesSection, EventCorrelations } from './DailyReportSections.jsx'
import {
  EventAssessments,
  BrainAuditSection,
  NeedsReviewSection,
} from './DailyEventReviewSections.jsx'

function hasNonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function hasNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0
}

function hasNonEmptyObject(value) {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length
  )
}

function hasFundamentalEvidence(report) {
  if (!report || typeof report !== 'object') return false
  if (hasNonEmptyText(report.fundamentalSummary || report.fundamentalInsight)) return true
  if (hasNonEmptyObject(report.fundamentals) || hasNonEmptyArray(report.fundamentals)) return true
  const finmindCount = parseNonNegativeCount(report.finmindDataCount)
  if (finmindCount != null && finmindCount > 0) return true
  const finmind = report.finmind && typeof report.finmind === 'object' ? report.finmind : null
  return Boolean(
    finmind &&
    ['revenue', 'valuation', 'balanceSheet', 'cashFlow', 'shareholding'].some((key) =>
      hasNonEmptyArray(finmind[key])
    )
  )
}

function resolveFundamentalEvidenceRows(report) {
  const finmindCount = parseNonNegativeCount(report?.finmindDataCount)
  const hasFundamentals = hasFundamentalEvidence(report)
  const fundamentalText =
    String(report?.fundamentalSummary || report?.fundamentalInsight || '').trim() ||
    (hasFundamentals
      ? '基本面資料已收錄。'
      : finmindCount == null
        ? '不知道有沒有收錄'
        : '基本面缺')
  const eventCount =
    (Array.isArray(report?.eventCorrelations) ? report.eventCorrelations.length : 0) +
    (Array.isArray(report?.eventAssessments) ? report.eventAssessments.length : 0) +
    (Array.isArray(report?.needsReview) ? report.needsReview.length : 0)
  return [
    {
      key: 'finmind',
      label: 'FinMind',
      value:
        finmindCount == null
          ? '筆數不明'
          : finmindCount === 0
            ? '報告內沒有資料'
            : `${finmindCount.toLocaleString()} 筆資料`,
    },
    { key: 'fundamentals', label: '基本面', value: fundamentalText },
    {
      key: 'events',
      label: '事件 / 新聞',
      value: eventCount > 0 ? `${eventCount} 件` : '報告內沒有資料',
    },
  ]
}

function normalizeCrossPortfolioEvents(events = []) {
  return (Array.isArray(events) ? events : [])
    .map((event) => {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return null
      const eventId = String(event.eventId || event.id || event.dedupKey || '').trim()
      const eventLabel = String(event.eventLabel || event.label || event.title || '').trim()
      const portfolios = (Array.isArray(event.portfolios) ? event.portfolios : [])
        .map((portfolio) => {
          const id = String(portfolio?.id || portfolio?.key || '').trim()
          const name = String(portfolio?.name || portfolio?.label || id).trim()
          if (!id) return null
          return {
            id,
            name: name || id,
            sharedStockCodes: Array.isArray(portfolio?.sharedStockCodes)
              ? portfolio.sharedStockCodes.map((code) => String(code || '').trim()).filter(Boolean)
              : [],
          }
        })
        .filter(Boolean)
      if (!eventId || !eventLabel || portfolios.length <= 1) return null
      return { eventId, eventLabel, portfolios }
    })
    .filter(Boolean)
}

// Module-local API for DailyReady meta until DailyReadyMetaDisclosure owns it in Phase 3.
export function CrossPortfolioEventsSection({ events = [] }) {
  const rows = normalizeCrossPortfolioEvents(events)
  if (rows.length === 0) return null

  return h(
    Card,
    {
      className: 'daily-cross-portfolio-events-card',
      'data-testid': 'daily-cross-portfolio-events',
      style: { marginBottom: 8 },
    },
    h(
      'details',
      null,
      h(
        'summary',
        {
          className: 'daily-archive-summary',
          style: { color: C.textSec },
        },
        '跨組合事件'
      ),
      h(
        'div',
        { style: { display: 'grid', gap: 10, marginTop: 10 } },
        rows.map((event) =>
          h(
            'div',
            {
              key: event.eventId,
              style: {
                display: 'grid',
                gap: 6,
                paddingTop: 8,
                borderTop: `1px solid ${alpha(C.ink, '0d')}`,
              },
            },
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 13,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 650,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.5,
                },
              },
              event.eventLabel
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                },
              },
              event.portfolios.map((portfolio) =>
                h(
                  Badge,
                  { key: portfolio.id, color: 'iron', size: 'xs' },
                  portfolio.sharedStockCodes.length > 0
                    ? `${portfolio.name} · ${portfolio.sharedStockCodes.join('/')}`
                    : portfolio.name
                )
              )
            )
          )
        )
      )
    )
  )
}

function DailyDataEvidenceCard({ report }) {
  if (!report || typeof report !== 'object') return null
  const rows = resolveFundamentalEvidenceRows(report)
  return h(
    Card,
    {
      'data-testid': 'daily-fundamentals-evidence',
      className: 'daily-data-evidence-card',
      style: { marginBottom: 8 },
    },
    h('div', { className: 'daily-data-evidence-title', style: { color: C.text } }, '資料證據'),
    h(
      'div',
      { style: { display: 'grid', gap: 8 } },
      rows.map((row) =>
        h(
          'div',
          {
            key: row.key,
            style: {
              display: 'grid',
              gridTemplateColumns: '92px minmax(0, 1fr)',
              gap: 10,
              alignItems: 'start',
              padding: '8px 0',
              borderTop: `1px solid ${alpha(C.ink, '0d')}`,
            },
          },
          h('div', { className: 'caps', style: { color: C.textMute } }, row.label),
          h(
            'div',
            { className: 'daily-data-evidence-value', style: { color: C.textSec } },
            row.value
          )
        )
      )
    )
  )
}

function renderArchiveSection({
  variant,
  archiveItems,
  canShowArchive,
  selectedArchiveDate,
  onSelectArchiveDate,
  showDiagnosticArchive,
  onShowDiagnosticArchiveChange,
  diagnosticArchiveCount,
}) {
  if (!canShowArchive) return null

  return h(
    Card,
    {
      key: `${variant}-archive`,
      className: 'daily-archive-card',
    },
    h(
      'details',
      null,
      h(
        'summary',
        {
          className: 'daily-archive-summary',
          style: { color: C.textSec },
        },
        '歷史紀錄'
      ),
      h(
        'div',
        { style: { marginTop: 10 } },
        h(DailyArchiveTimeline, {
          items: archiveItems,
          selectedDate: selectedArchiveDate,
          onSelect: onSelectArchiveDate,
          showDiagnosticEntries: showDiagnosticArchive,
          onShowDiagnosticEntriesChange: onShowDiagnosticArchiveChange,
          diagnosticCount: diagnosticArchiveCount,
        })
      )
    )
  )
}

/**
 * Daily evidence block used by partial, partial-gate, and legacy surfaces.
 *
 * @param {{
 *   variant: 'partial-gate' | 'partial' | 'legacy',
 *   report: any,
 *   holdings?: any[],
 *   viewMode?: string,
 *   focusedStockCode?: string | null,
 *   acceptedRowKinds: string[],
 *   canShowDataSections?: boolean,
 *   canShowActions?: boolean,
 *   isInsiderCompressed?: boolean,
 *   dailyExpanded?: boolean,
 *   onToggleDailyExpanded?: () => void,
 *   newsEvents?: any[],
 *   onNavigate?: (route: string) => void,
 *   onNavigateExpand?: (id: any) => void,
 *   archiveItems?: any[],
 *   canShowArchive?: boolean,
 *   selectedArchiveDate?: string,
 *   onSelectArchiveDate?: (date: string) => void,
 *   showDiagnosticArchive?: boolean,
 *   onShowDiagnosticArchiveChange?: (nextValue: boolean) => void,
 *   diagnosticArchiveCount?: number,
 *   canShowHitRate?: boolean,
 *   hitRows?: any[],
 *   crossPortfolioEvents?: any[],
 *   showPdfExport?: boolean,
 *   pdfExportStatus?: string,
 *   pdfExportReason?: any,
 *   pdfBlockedUrl?: string | null,
 *   benchmarkPending?: boolean,
 *   printGateBenchmarkStatus?: string,
 *   isQuickPdf?: boolean,
 *   exportBlockReason?: string | null,
 *   onExportPdf?: (event: any) => void,
 *   legacyActionSlot?: any,
 * }} props
 */
export function DailyReportEvidenceSections({
  variant,
  report,
  reportDay = null,
  holdings = [],
  viewMode = 'retail',
  focusedStockCode = null,
  acceptedRowKinds,
  canShowDataSections = false,
  canShowActions = false,
  isInsiderCompressed = false,
  dailyExpanded = false,
  onToggleDailyExpanded,
  newsEvents = [],
  onNavigate = () => {},
  onNavigateExpand = () => {},
  archiveItems = [],
  canShowArchive = false,
  selectedArchiveDate = '',
  onSelectArchiveDate,
  showDiagnosticArchive = false,
  onShowDiagnosticArchiveChange,
  diagnosticArchiveCount = 0,
  crossPortfolioEvents = [],
  showPdfExport = false,
  pdfExportStatus = 'idle',
  pdfExportReason = null,
  pdfBlockedUrl = null,
  benchmarkPending = false,
  printGateBenchmarkStatus = 'idle',
  isQuickPdf = false,
  exportBlockReason = null,
  onExportPdf,
  legacyActionSlot = null,
}) {
  const isLegacy = variant === 'legacy'
  const suppressAllWhenCompressed = variant === 'partial-gate' || variant === 'partial'
  if (!report || !canShowDataSections || (suppressAllWhenCompressed && isInsiderCompressed)) {
    return null
  }

  const hideStockBreakdownWhenCompressed = isLegacy && isInsiderCompressed
  const effectiveShowPdfExport = variant === 'partial-gate' ? false : Boolean(showPdfExport)

  return h(
    'div',
    {
      'data-testid': 'daily-data-sections',
      style: { display: 'grid', gap: 8, marginTop: 24 },
    },
    !hideStockBreakdownWhenCompressed &&
      h(StockBreakdownSection, {
        reportDay,
        key: `${variant}-stock-breakdown`,
        holdings,
        dailyReport: report,
        viewMode,
        focusedStockCode,
        acceptedRowKinds,
      }),
    h(DailyDataEvidenceCard, { key: `${variant}-fundamentals`, report }),
    h(DailyReportSummary, {
      key: `${variant}-summary`,
      report,
      expanded: dailyExpanded,
      onToggle: onToggleDailyExpanded,
    }),
    effectiveShowPdfExport &&
      (() => {
        // 2026-06-03 W2: when the surface selector flagged a cross-date
        // archive PDF block, the button stays visible but disabled with
        // explicit copy. See docs/decisions/2026-06-03-daily-surface-selector.md §4.
        const isArchiveContextBlock = exportBlockReason === 'archive-context-not-synced'
        const buttonDisabled =
          pdfExportStatus === 'writing' || benchmarkPending || isArchiveContextBlock
        const buttonTitle = isArchiveContextBlock
          ? '歷史持倉快照尚未同步，暫不輸出 PDF'
          : benchmarkPending
            ? '正在載入大盤比較資料…'
            : isQuickPdf
              ? '快版 PDF 會標示資料尚未完整確認'
              : '在新分頁開啟收盤分析報告，可切 C/D 封面後存 PDF'
        const buttonLabel = isArchiveContextBlock
          ? '歷史持倉未同步'
          : benchmarkPending
            ? '大盤比較載入中…'
            : isQuickPdf
              ? '輸出快版 PDF →'
              : reportDay
                ? `輸出 ${reportDay} PDF →`
                : '輸出今日 PDF →'
        return h(
          Button,
          {
            key: `${variant}-pdf-export`,
            className: 'daily-pdf-export-button',
            'data-testid': 'daily-pdf-export-button',
            'data-benchmark-gate': printGateBenchmarkStatus,
            'data-export-block-reason': exportBlockReason || '',
            disabled: buttonDisabled,
            'aria-disabled': buttonDisabled ? 'true' : undefined,
            title: buttonTitle,
            onClick: buttonDisabled ? undefined : onExportPdf,
            style: {
              border: `1px solid ${alpha(C.cta, '2a')}`,
              background: alpha(C.cta, '08'),
              color: C.textSec,
              cursor: buttonDisabled ? 'not-allowed' : 'pointer',
              marginBottom: 8,
              opacity: buttonDisabled ? 0.55 : 1,
            },
          },
          buttonLabel
        )
      })(),
    pdfExportStatus === 'error' &&
      h(
        'div',
        {
          key: `${variant}-pdf-export-error`,
          className: 'daily-pdf-export-error',
          'data-testid': 'daily-pdf-export-error',
          role: 'status',
          style: {
            margin: '0 0 8px',
            background: alpha(C.down, '12'),
            color: C.down,
          },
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
      ),
    dailyExpanded &&
      h(
        'div',
        { key: `${variant}-expanded` },
        h(HoldingsChanges, { changes: report.changes, viewMode, report }),
        h(AnomaliesSection, { anomalies: report.anomalies, viewMode }),
        h(EventCorrelations, { correlations: report.eventCorrelations, viewMode }),
        h(EventAssessments, {
          assessments: report.eventAssessments,
          newsEvents,
          onNavigate,
          onNavigateExpand,
        }),
        canShowActions && h(BrainAuditSection, { brainAudit: report.brainAudit }),
        h(NeedsReviewSection, {
          needsReview: report.needsReview,
          onNavigate,
          onExpand: onNavigateExpand,
        })
      ),
    renderArchiveSection({
      variant,
      archiveItems,
      canShowArchive,
      selectedArchiveDate,
      onSelectArchiveDate,
      showDiagnosticArchive,
      onShowDiagnosticArchiveChange,
      diagnosticArchiveCount,
    }),
    h(CrossPortfolioEventsSection, {
      key: `${variant}-cross-portfolio-events`,
      events: crossPortfolioEvents,
    }),
    isLegacy ? legacyActionSlot : null
  )
}

export default DailyReportEvidenceSections
