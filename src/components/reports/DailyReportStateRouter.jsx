// @ts-check
import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { C } from '../../theme.js'
import { StaleBadge, AccuracyGateBlock } from '../common'
import { formatAsOfMonthDay } from '../../lib/asOfPresentation.js'
import { getTaipeiClock } from '../../lib/datetime.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { resolveDailyPanelFreshnessLabel } from '../../lib/dailyReportHelpers.js'
import DailyHero from './DailyHero.jsx'
import { DailyHitRateHistorySection } from './DailyHitRateHistory.jsx'
import { ComplianceNoteCard } from './ComplianceNoteCard.jsx'
import { DailyAnalysisErrorSurface } from './DailyAnalysisCtas.jsx'
import { AnalyzingState } from './AnalyzingState.jsx'
import { ReviewGateCard } from './ReviewGateCard.jsx'
import { DailyV3RitualSurface } from './DailyV3RitualSurface.jsx'
import DailyWaitingState from './DailyWaitingState.jsx'
import DailyPartialState from './DailyPartialState.jsx'
import DailyReadyState from './DailyReadyState.jsx'
import { DailyReportEvidenceSections } from './DailyReportEvidenceSections.jsx'
import DailyReadyMetaDisclosure, { DailyReadyMetaStack } from './DailyReadyMetaDisclosure.jsx'
import SourceCompletenessBadge from './SourceCompletenessBadge.jsx'
import { DatasetTimelineStrip } from './DatasetTimelineStrip.jsx'
import { MorningNoteSection } from './MorningNoteSection.jsx'
import { FixedClosingReportView } from './FixedClosingReportView.jsx'
import { isFixedFormatDailyReport } from '../../lib/fixedClosingReport.js'

const READY_STOCK_BREAKDOWN_ROW_KINDS = Object.freeze(['ai'])
const PARTIAL_STOCK_BREAKDOWN_ROW_KINDS = Object.freeze(['ai', 'fallback'])

const noop = () => {}

function renderDisabledPreliminaryPdfSlot(report, canExportPdf = false, options = {}) {
  if (canExportPdf && !options.force) return null
  if (report?.analysisStage !== 't0-preliminary') return null
  // Preserve the disabled export slot for t0 while the partial UI owns the visible actions.
  return h(
    'button',
    {
      type: 'button',
      hidden: true,
      'data-testid': 'daily-pdf-export-button',
      disabled: true,
      title: '最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容',
    },
    '輸出今日 PDF（限資料確認版）'
  )
}

// First thing on the page when the newest report is not the last trading day's.
function OutdatedReportNotice({
  newestDay,
  lastDay,
  lastClosedTradingDay,
  reportDay,
  historyLoadFailed = false,
}) {
  const clock = getTaipeiClock(new Date())
  const waitingForTonight =
    Boolean(lastClosedTradingDay) &&
    lastClosedTradingDay === clock.marketDate &&
    clock.minutes < 22 * 60 + 55
  const fallbackDay = reportDay || newestDay
  const message = historyLoadFailed
    ? `收盤分析讀取失敗${fallbackDay ? `，下面是這台裝置上次存的 ${fallbackDay}` : ''}。`
    : waitingForTonight
      ? `${lastDay} 的收盤分析晚上 22:35 出${reportDay ? `，下面是 ${reportDay} 的` : ''}。`
      : `最近一個交易日 ${lastDay} 沒有可顯示的收盤分析${reportDay ? `，下面是 ${reportDay} 的報告` : ''}。`
  return h(
    'div',
    {
      className: 'daily-outdated-report',
      'data-testid': 'daily-outdated-report',
      role: 'note',
    },
    h(
      'p',
      { className: 'serif daily-outdated-report-title' },
      historyLoadFailed ? '收盤分析讀取失敗' : `最新一份是 ${newestDay}`
    ),
    h('p', null, message)
  )
}

function renderDailyShell(routedDailyState, children, options = {}) {
  const props = {
    'data-testid': 'daily-panel',
    'data-daily-state': routedDailyState,
    className: 'editorial-shell',
  }
  if (options.style) props.style = options.style
  return h('div', props, ...children, options.historyAction, options.historySection)
}

export function DailyReportStateRouter({
  variant = 'auto',
  state = {},
  reports = {},
  ritual = {},
  holdings = {},
  cards = {},
  accuracy = {},
  pdf = {},
  actions = {},
  manualAnalysisEnabled = true,
  canRunAnalysis = true,
}) {
  // prettier-ignore
  const { routedDailyState = 'legacy', isDailyWaiting = false, isDailyPartial = false, isDailyReady = false, isAccuracyBlockedPartialSurface = false, isInsiderCompressed = false, isCanonicalCaptureMode = false, isPreliminaryReport = false, analyzing = false, analyzeStep = '', manualAiNotice = '', hasPendingReview = false, viewMode = 'retail', morningNote = null, dailyExpanded = false, autoConfirmState = null, demoStateOverride = null, selectedRitualDate = '', showDiagnosticArchive = false, diagnosticArchiveCount = 0, researchAuthWarning = '', staleStatus = 'fresh', lastClosedTradingDay = null, historyLoadFailed = false, newestOutdatedDay = null, reportDay = null } = state
  // prettier-ignore
  const { stateSurfaceReport = null, dataSectionReport = null, visibleRitualReport = null, dailyAnalysisErrorReport = null, panelDailyReport = null, inferredYesterdayReport = null, analysisHistory = [] } = reports
  // prettier-ignore
  const { archive = [], hero = {}, copyText = '', pillars = [], holdingActions = [], hitRows = [], hitHistory = null, canShowActions = false, canShowArchive = false, canShowDataSections = false, canShowHitRate = false, isStreaming = false, report: ritualReport = null } = ritual
  // prettier-ignore
  const { holdings: portfolioHoldings = [], watchlist = [], tradeLog = [], weeklyHitRate = null, weeklyHitRateBreakdown = null, weeklyAccountability = null, marketSnapshot = null, previewEvents = [], portfolioFloat = null, portfolioFloatPct = null, portfolioFloatCoverageNote = '', portfolioFloatIsIntraday = false, countdownToOpenMs = null } = holdings
  // prettier-ignore
  const { complianceNote = '', sourceCompleteness = null, datasetStatus = null, dataSectionCrossPortfolioEvents = [], liveNeedsReview = [], dailyDemoStateToggle = null, newsEvents = [] } = cards
  // prettier-ignore
  const { dailyAccuracyGate = null, dailyAccuracyGateKey = '', showDailyAccuracyGate = false, onRetryDailyAccuracyGate = noop, onDismissDailyAccuracyGate = noop } = accuracy
  // prettier-ignore
  const { canExportDailyPdf = false, exportBlockReason = null, pdfExportStatus = 'idle', pdfExportReason = null, pdfBlockedUrl = null, coverVariant = 'C', onCoverVariantChange = noop, benchmarkPending = false, printGateBenchmarkStatus = 'idle', onExportPdf = noop } = pdf
  // prettier-ignore
  const { onAddTradeClick = noop, onViewYesterday = noop, onSelectWaitingArchiveDate = noop, onReviewHoldings = noop, onDelayAnalysis = noop, onRunAnalysis = noop, onPreviewReport = noop, onNavigateNeedsReview = noop, onFeedback = noop, onResearch = noop, onToggleDailyExpanded = noop, onNavigate = noop, onNavigateExpand = noop, onSelectArchiveDate = noop, onShowDiagnosticArchiveChange = noop } = actions
  const effectiveCanRunAnalysis = manualAnalysisEnabled !== false && canRunAnalysis !== false
  const runDisabledReason = effectiveCanRunAnalysis ? undefined : 'system-managed'

  const resolvedVariant =
    variant !== 'auto'
      ? variant
      : isDailyWaiting
        ? 'waiting'
        : isFixedFormatDailyReport(visibleRitualReport)
          ? 'fixed'
          : isDailyPartial && !analyzing && isAccuracyBlockedPartialSurface && !isInsiderCompressed
            ? 'partial-gate'
            : isDailyPartial && !analyzing
              ? 'partial'
              : isDailyReady && !isInsiderCompressed
                ? 'ready'
                : 'legacy'

  const historyId = `daily-hit-history-${useId()}`
  const focusOnOpenRef = useRef(false)
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [historyHeading, attachHistoryHeading] = useState(null)
  const [historyToggle, attachHistoryToggle] = useState(null)
  useEffect(() => {
    focusOnOpenRef.current = historyExpanded
  }, [historyExpanded])
  useEffect(() => {
    if (historyExpanded && historyHeading && focusOnOpenRef.current) {
      focusOnOpenRef.current = false
      historyHeading.focus()
      historyHeading?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [historyExpanded, historyHeading])
  const toggleHistory = () => {
    setHistoryExpanded(!historyExpanded)
    if (historyExpanded) historyToggle?.focus()
  }
  const historyButtonProps = {
    ref: attachHistoryToggle,
    'aria-expanded': historyExpanded,
    'aria-controls': historyId,
  }
  const historyShell = {
    historyAction: h(
      'button',
      {
        ...historyButtonProps,
        type: 'button',
        'data-testid': 'daily-hit-history-toggle',
        className: 'btn ghost',
        onClick: toggleHistory,
      },
      '歷史命中率'
    ),
    historySection: h(DailyHitRateHistorySection, {
      id: historyId,
      expanded: historyExpanded,
      headingRef: attachHistoryHeading,
      history: hitHistory,
    }),
  }

  const renderPanelShell = (shellState, children, options) =>
    renderDailyShell(
      shellState,
      [
        (newestOutdatedDay || (historyLoadFailed && resolvedVariant !== 'waiting')) &&
          h(OutdatedReportNotice, {
            key: 'outdated-report',
            newestDay: newestOutdatedDay || reportDay || '',
            lastDay: formatAsOfMonthDay(lastClosedTradingDay),
            lastClosedTradingDay,
            // The waiting page shows no report, so it cannot point at one.
            reportDay: resolvedVariant === 'waiting' ? null : reportDay,
            historyLoadFailed,
          }),
        ...children,
      ],
      options
    )

  const dismissDailyAccuracyGate = () => onDismissDailyAccuracyGate(dailyAccuracyGateKey)
  const topComplianceNote =
    isInsiderCompressed && h(ComplianceNoteCard, { note: complianceNote, role: 'top-banner' })
  const bottomComplianceNote =
    !isInsiderCompressed &&
    isViewModeEnabled('showComplianceNote', viewMode) &&
    h(ComplianceNoteCard, { note: complianceNote })
  const renderAnalysisError = () =>
    dailyAnalysisErrorReport?.aiError &&
    h(DailyAnalysisErrorSurface, {
      key: 'daily-analysis-error-surface',
      error: dailyAnalysisErrorReport.aiError,
      onRetry: effectiveCanRunAnalysis ? onRunAnalysis : undefined,
      analyzing,
      canRunAnalysis: effectiveCanRunAnalysis,
      context: { date: dailyAnalysisErrorReport?.date },
    })

  const renderSourceBadgeRow = (key = 'source-badge-row') =>
    dataSectionReport
      ? h(
          'div',
          {
            key,
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              maxWidth: '100%',
              marginBottom: 12,
              flexWrap: 'wrap',
            },
          },
          datasetStatus?.byDataset?.size > 0
            ? h(DatasetTimelineStrip, {
                key: `${key}-timeline`,
                datasetStatus,
              })
            : h('span', { key: `${key}-timeline-placeholder` }),
          h(SourceCompletenessBadge, sourceCompleteness)
        )
      : null

  const sharedEvidenceProps = {
    reportDay,
    dailyExpanded,
    onToggleDailyExpanded,
    newsEvents,
    onNavigate,
    onNavigateExpand,
    archiveItems: archive,
    selectedArchiveDate: selectedRitualDate,
    onSelectArchiveDate,
    showDiagnosticArchive,
    onShowDiagnosticArchiveChange,
    diagnosticArchiveCount,
    pdfExportStatus,
    pdfExportReason,
    pdfBlockedUrl,
    benchmarkPending,
    printGateBenchmarkStatus,
    onExportPdf,
    exportBlockReason,
    crossPortfolioEvents: dataSectionCrossPortfolioEvents,
  }

  const buildDailyReadyMetaProps = ({
    report,
    aiInsightReport = ritualReport,
    showAiInsight = canShowActions && !showDailyAccuracyGate,
    includeEvidenceMeta = true,
    aiAccuracyGate = null,
    aiOnRetry = null,
    aiOnDismiss = null,
  }) => {
    const evidenceMeta = includeEvidenceMeta
      ? {
          summary: { expanded: dailyExpanded, onToggle: onToggleDailyExpanded },
          archive: {
            canShow: canShowArchive,
            items: archive,
            selectedDate: selectedRitualDate,
            onSelect: onSelectArchiveDate,
            showDiagnosticEntries: showDiagnosticArchive,
            onShowDiagnosticEntriesChange: onShowDiagnosticArchiveChange,
            diagnosticCount: diagnosticArchiveCount,
          },
          hitRate: { canShow: canShowHitRate, rows: hitRows },
          crossPortfolioEvents: dataSectionCrossPortfolioEvents,
        }
      : { summary: null, archive: null, hitRate: null, crossPortfolioEvents: [] }

    return {
      report,
      viewMode,
      analysisHistory,
      autoConfirmState,
      showAutoConfirm: isPreliminaryReport && !analyzing,
      actionState: {
        canShow: canShowActions,
        analyzing,
        analyzeStep,
        hasPendingReview,
      },
      ritualActions: { pillars, holdingActions },
      onRunAnalysis: effectiveCanRunAnalysis ? onRunAnalysis : undefined,
      onResearch,
      historyAction: resolvedVariant === 'legacy' ? historyShell.historyAction : null,
      researchAuthWarning,
      canRunAnalysis: effectiveCanRunAnalysis,
      aiInsight: {
        report: aiInsightReport,
        show: showAiInsight,
        onFeedback,
        streaming: isStreaming,
        accuracyGate: aiAccuracyGate,
        onRetry: aiOnRetry,
        onDismiss: aiOnDismiss,
      },
      ...evidenceMeta,
    }
  }

  if (resolvedVariant === 'fixed') {
    return renderPanelShell(
      'fixed',
      [
        topComplianceNote,
        h(FixedClosingReportView, {
          report: visibleRitualReport,
          viewMode,
          archive: isInsiderCompressed ? [] : archive,
          selectedArchiveDate: selectedRitualDate,
          onSelectArchiveDate,
          historyAction: historyShell.historyAction,
          onExportPdf,
          canExportPdf: canExportDailyPdf,
          pdfExportStatus,
          pdfExportReason,
          pdfBlockedUrl,
          benchmarkPending,
          printGateBenchmarkStatus,
          onRunAnalysis: effectiveCanRunAnalysis ? onRunAnalysis : undefined,
          canRunAnalysis: effectiveCanRunAnalysis,
          analyzing,
          manualAiNotice,
          stateToggle: dailyDemoStateToggle,
        }),
        bottomComplianceNote,
      ],
      { ...historyShell, historyAction: null }
    )
  }

  if (resolvedVariant === 'waiting') {
    return renderPanelShell(
      routedDailyState,
      [
        topComplianceNote,
        h(DailyWaitingState, {
          dailyReport: stateSurfaceReport,
          yesterdayReport: isInsiderCompressed ? null : inferredYesterdayReport,
          morningNote,
          viewMode,
          holdings: portfolioHoldings,
          watchlist,
          tradeLog,
          weeklyHitRate,
          weeklyHitRateBreakdown,
          portfolioFloat,
          portfolioFloatPct,
          portfolioFloatCoverageNote,
          portfolioFloatIsIntraday,
          countdownToOpenMs,
          onAddTradeClick,
          onViewYesterday,
          onViewHistory: toggleHistory,
          historyButtonProps,
          stateToggle: dailyDemoStateToggle,
          archive: isInsiderCompressed ? [] : archive,
          historyLoadFailed,
          onSelectArchiveDate: onSelectWaitingArchiveDate,
        }),
        bottomComplianceNote,
      ],
      { ...historyShell, historyAction: null }
    )
  }

  if (resolvedVariant === 'partial-gate') {
    return renderPanelShell(
      routedDailyState,
      [
        renderSourceBadgeRow('partial-gate-source-badge'),
        h(DailyPartialState, {
          dailyReport: stateSurfaceReport,
          reportDay,
          weeklyAccountability,
          analysisHistory,
          weeklyHitRate,
          marketSnapshot,
          previewEvents,
          onStartAnalysis: effectiveCanRunAnalysis ? onRunAnalysis : undefined,
          runDisabledReason,
          onReviewHoldings,
          onDelayAnalysis,
          historyAction: historyShell.historyAction,
          analyzing,
          stateToggle: dailyDemoStateToggle,
          ctaPolicy: {
            showStartButton: false,
            autoConfirmHint: '準確性閘門未通過',
          },
          accuracyGateSlot:
            dailyAccuracyGate &&
            h(AccuracyGateBlock, {
              reason: dailyAccuracyGate.reason,
              resource: dailyAccuracyGate.resource,
              context: {
                ...dailyAccuracyGate.context,
                loginAvailable: false,
              },
              onRetry: effectiveCanRunAnalysis ? onRetryDailyAccuracyGate : undefined,
              onDismiss: dismissDailyAccuracyGate,
            }),
        }),
        h(DailyReportEvidenceSections, {
          key: 'partial-gate-sections',
          variant: 'partial-gate',
          report: dataSectionReport,
          holdings: portfolioHoldings,
          viewMode,
          focusedStockCode: state.focusedStockCode,
          acceptedRowKinds: PARTIAL_STOCK_BREAKDOWN_ROW_KINDS,
          canShowDataSections,
          canShowActions,
          isInsiderCompressed,
          showPdfExport: false,
          canShowArchive,
          ...sharedEvidenceProps,
        }),
        renderDisabledPreliminaryPdfSlot(panelDailyReport, canExportDailyPdf, { force: true }),
        renderAnalysisError(),
        bottomComplianceNote,
      ],
      { ...historyShell, historyAction: null }
    )
  }

  if (resolvedVariant === 'partial') {
    return renderPanelShell(
      routedDailyState,
      [
        topComplianceNote,
        renderSourceBadgeRow('partial-source-badge'),
        h(DailyPartialState, {
          dailyReport: stateSurfaceReport,
          reportDay,
          weeklyAccountability: isInsiderCompressed ? [] : weeklyAccountability,
          analysisHistory: isInsiderCompressed ? [] : analysisHistory,
          weeklyHitRate: isInsiderCompressed ? null : weeklyHitRate,
          marketSnapshot: isInsiderCompressed ? null : marketSnapshot,
          previewEvents: isInsiderCompressed ? [] : previewEvents,
          onStartAnalysis: effectiveCanRunAnalysis ? onRunAnalysis : undefined,
          runDisabledReason,
          onReviewHoldings,
          onDelayAnalysis,
          historyAction: historyShell.historyAction,
          analyzing,
          stateToggle: dailyDemoStateToggle,
          ctaPolicy: {
            showStartButton:
              demoStateOverride === 'partial' ||
              !autoConfirmState ||
              autoConfirmState.status === 'cooldown' ||
              autoConfirmState.status === 'error' ||
              autoConfirmState.status === 'waiting',
            autoConfirmHint:
              autoConfirmState?.status === 'checking'
                ? '自動確認中…'
                : autoConfirmState?.status === 'triggered'
                  ? '已自動觸發分析'
                  : '尚未確認',
          },
        }),
        h(DailyReportEvidenceSections, {
          key: 'partial-sections',
          variant: 'partial',
          report: dataSectionReport,
          holdings: portfolioHoldings,
          viewMode,
          focusedStockCode: state.focusedStockCode,
          acceptedRowKinds: PARTIAL_STOCK_BREAKDOWN_ROW_KINDS,
          canShowDataSections,
          canShowActions,
          isInsiderCompressed,
          // 2026-06-03 W2 R2 (Codex PR #334 review §A7 NEW bug): when the
          // surface selector blocks export for a cross-date archive PDF
          // (canExportDailyPdf=false, exportBlockReason='archive-context-not-synced'),
          // EvidenceSections still needs to render the button so its
          // disabled state + visible copy is reachable. Without this, the
          // button vanishes entirely and the user gets no archive-block
          // feedback in the evidence-tab surface.
          showPdfExport: canExportDailyPdf || exportBlockReason === 'archive-context-not-synced',
          canShowArchive,
          ...sharedEvidenceProps,
        }),
        renderDisabledPreliminaryPdfSlot(panelDailyReport, canExportDailyPdf),
        renderAnalysisError(),
        bottomComplianceNote,
      ],
      { ...historyShell, historyAction: null }
    )
  }

  if (resolvedVariant === 'ready') {
    return renderPanelShell(
      routedDailyState,
      [
        renderSourceBadgeRow('ready-source-badge'),
        hasPendingReview &&
          h(ReviewGateCard, {
            pendingReviewItems: liveNeedsReview,
            onNavigateReview: onNavigateNeedsReview,
            actionLabel: '收盤分析',
            viewMode,
          }),
        h(DailyReadyState, {
          dailyReport: stateSurfaceReport,
          reportDay,
          holdings: portfolioHoldings,
          analysisHistory,
          viewMode,
          analyzing,
          analyzeStep,
          onPreviewReport,
          historyAction: historyShell.historyAction,
          onExportPdf,
          canExportPdf: canExportDailyPdf,
          exportBlockReason,
          pdfExportStatus,
          pdfExportReason,
          pdfBlockedUrl,
          coverVariant,
          onCoverVariantChange,
          printGateBenchmarkStatus,
          benchmarkPending,
          accuracyGate:
            !isCanonicalCaptureMode && !dailyAnalysisErrorReport?.aiError
              ? dailyAccuracyGate
              : null,
          showAccuracyGate:
            !isCanonicalCaptureMode && showDailyAccuracyGate && !dailyAnalysisErrorReport?.aiError,
          onRetryGate: effectiveCanRunAnalysis ? onRetryDailyAccuracyGate : undefined,
          onDismissGate: dismissDailyAccuracyGate,
          stateToggle: dailyDemoStateToggle,
          focusedStockCode: state.focusedStockCode,
        }),
        renderAnalysisError(),
        bottomComplianceNote,
        h(DailyReadyMetaDisclosure, buildDailyReadyMetaProps({ report: visibleRitualReport })),
      ],
      { ...historyShell, historyAction: null }
    )
  }

  return renderPanelShell(
    routedDailyState,
    [
      topComplianceNote,
      h(
        'section',
        {
          style: {
            padding: '40px 0 34px',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            { className: 'caps', style: { color: C.textMute } },
            '收盤分析 · 事件驗證 · 約 8 分鐘'
          ),
          dataSectionReport && h(SourceCompletenessBadge, sourceCompleteness)
        ),
        h(
          'h2',
          {
            className: 'serif display-section',
            style: {
              margin: '16px 0 0',
              color: C.text,
              maxWidth: 760,
            },
          },
          routedDailyState === 'waiting'
            ? historyLoadFailed
              ? '收盤分析讀取失敗，請稍後再試。'
              : '目前沒有可顯示的最新收盤分析。'
            : routedDailyState === 'partial'
              ? '不是完整確認版。'
              : '盤後兩步驟。'
        ),
        h(
          'p',
          {
            style: {
              margin: '18px 0 0',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 15,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.75,
              color: C.textSec,
              maxWidth: 680,
            },
          },
          routedDailyState === 'waiting'
            ? '現有資料不足以顯示判斷。'
            : routedDailyState === 'partial'
              ? '這份不是完整的資料確認版。'
              : '不是即時資訊流，是每天一次的儀式。完成它，明天才看得清。'
        )
      ),
      h(DailyV3RitualSurface, {
        state: routedDailyState,
        analyzing,
        analyzeStep,
        generatedAtLabel: panelDailyReport?.time ? `${panelDailyReport.time} 產出` : '已完成',
        stockSignalMeta: panelDailyReport?.stockSignalMeta,
      }),
      bottomComplianceNote,
      (!dataSectionReport || !canShowDataSections) &&
        h('div', { className: 'daily-ready-meta-actions' }, historyShell.historyAction),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginTop: 56,
            marginBottom: 8,
            flexWrap: 'wrap',
          },
        },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 12, color: C.textMute, fontWeight: 600 } }, '資料狀態'),
        h(StaleBadge, {
          status: staleStatus,
          label: resolveDailyPanelFreshnessLabel(staleStatus),
          title: 'daily panel freshness',
        })
      ),
      h(MorningNoteSection, {
        morningNote,
        viewMode,
        holdings: portfolioHoldings,
        watchlist,
        tradeLog,
      }),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 8,
            marginBottom: 8,
          },
        },
        h(DailyHero, {
          hero,
          reportDay,
          copyText,
          streaming: isStreaming && routedDailyState === 'ready',
        }),
        renderAnalysisError()
      ),
      analyzing && h(AnalyzingState, { step: analyzeStep }),
      dataSectionReport &&
        canShowDataSections &&
        h(
          'div',
          null,
          hasPendingReview &&
            h(ReviewGateCard, {
              pendingReviewItems: liveNeedsReview,
              onNavigateReview: onNavigateNeedsReview,
              actionLabel: '重新分析',
              viewMode,
            }),
          h(DailyReadyMetaStack, {
            ...buildDailyReadyMetaProps({
              report: dataSectionReport,
              aiInsightReport: dataSectionReport,
              showAiInsight: canShowActions,
              includeEvidenceMeta: false,
              aiAccuracyGate:
                showDailyAccuracyGate && !dataSectionReport?.aiError ? dailyAccuracyGate : null,
              aiOnRetry: effectiveCanRunAnalysis ? onRetryDailyAccuracyGate : undefined,
              aiOnDismiss: dismissDailyAccuracyGate,
            }),
            key: 'legacy-ready-meta-stack',
          }),
          h(DailyReportEvidenceSections, {
            key: 'legacy-evidence-sections',
            variant: 'legacy',
            report: dataSectionReport,
            holdings: portfolioHoldings,
            viewMode,
            focusedStockCode: state.focusedStockCode,
            acceptedRowKinds: READY_STOCK_BREAKDOWN_ROW_KINDS,
            canShowDataSections,
            canShowActions,
            isInsiderCompressed,
            // 2026-06-03 W2 R2 (Codex PR #334 review §A7 NEW bug): when the
            // surface selector blocks export for a cross-date archive PDF
            // (canExportDailyPdf=false, exportBlockReason='archive-context-not-synced'),
            // EvidenceSections still needs to render the button so its
            // disabled state + visible copy is reachable. Without this, the
            // button vanishes entirely and the user gets no archive-block
            // feedback in the evidence-tab surface.
            showPdfExport: canExportDailyPdf || exportBlockReason === 'archive-context-not-synced',
            canShowArchive: !isDailyWaiting && canShowArchive,
            canShowHitRate,
            hitRows,
            ...sharedEvidenceProps,
          })
        ),
    ],
    {
      ...historyShell,
      historyAction: null,
      style: { paddingTop: 'clamp(54px, 6vw, 82px)', paddingBottom: 88 },
    }
  )
}

export default DailyReportStateRouter
