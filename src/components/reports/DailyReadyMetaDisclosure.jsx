// @ts-check
import { createElement as h } from 'react'
import { CHIPS_NAV_LABEL } from '../../lib/navigationTabs.js'
import { Button } from '../common'
import { AnalysisStageCard } from './AnalysisStageCard.jsx'
import { RitualModeCard } from './RitualModeCard.jsx'
import { AutoConfirmCard } from './AutoConfirmCard.jsx'
import { SameDayDiffCard } from './SameDayDiffCard.jsx'
import { WeeklyExportNarrativeCard } from './WeeklyExportNarrativeCard.jsx'
import DailyPillars from './DailyPillars.jsx'
import DailyHoldingActions from './DailyHoldingActions.jsx'
import { AIInsightSection } from './AIInsightSection.jsx'
import { DailyReportSummary } from './DailyReportSummary.jsx'
import DailyArchiveTimeline from './DailyArchiveTimeline.jsx'
// Phase 3 P2-1 deferred extract: CrossPortfolioEventsSection still lives in
// EvidenceSections to avoid spending a sixth source file in this PR.
import { CrossPortfolioEventsSection } from './DailyReportEvidenceSections.jsx'

function hasItems(value) {
  return Array.isArray(value) && value.length > 0
}

function getRunAnalysisLabel({ analyzing, analyzeStep, hasPendingReview, showAutoConfirm }) {
  if (analyzing) return analyzeStep || '分析中...'
  if (hasPendingReview) return '重新分析並自動驗證事件'
  if (showAutoConfirm) return '跑資料確認版'
  return '重新分析今日收盤'
}

function renderActionControls({
  actionState = {},
  showAutoConfirm = false,
  canRunAnalysis = true,
  onRunAnalysis,
  onResearch,
  researchAuthWarning = '',
  historyAction = null,
}) {
  if (!actionState.canShow && !historyAction) return null
  const { analyzing = false, analyzeStep = '', hasPendingReview = false } = actionState

  return h(
    'div',
    { className: 'daily-ready-meta-actions' },
    historyAction,
    actionState.canShow &&
      canRunAnalysis !== false &&
      h(
        Button,
        {
          key: 'rerun-meta',
          'data-testid': 'run-daily-analysis-btn',
          onClick: (ev) => {
            ev.stopPropagation()
            onRunAnalysis?.(ev)
          },
          disabled: analyzing,
        },
        getRunAnalysisLabel({ analyzing, analyzeStep, hasPendingReview, showAutoConfirm })
      ),
    actionState.canShow &&
      h(
        Button,
        {
          key: 'research-meta',
          color: 'positive',
          'data-testid': 'go-research-btn',
          onClick: (ev) => {
            ev.stopPropagation()
            onResearch?.(ev)
          },
        },
        `前往${CHIPS_NAV_LABEL}`
      ),
    actionState.canShow && researchAuthWarning
      ? h(
          'div',
          {
            key: 'research-auth-warning',
            className: 'daily-ready-meta-auth-warning',
            role: 'status',
          },
          researchAuthWarning
        )
      : null
  )
}

/**
 * Private Panel reuse helper. It is exported for DailyReportPanel only and is
 * intentionally not re-exported from the Panel compatibility surface.
 *
 * @param {{
 *   report?: any,
 *   viewMode?: string,
 *   analysisHistory?: any[],
 *   autoConfirmState?: any,
 *   showAutoConfirm?: boolean,
 *   actionState?: { canShow?: boolean, analyzing?: boolean, analyzeStep?: string, hasPendingReview?: boolean },
 *   ritualActions?: { pillars?: any[], holdingActions?: any[] },
 *   onRunAnalysis?: (ev?: any) => void,
 *   historyAction?: any,
 *   onResearch?: (ev?: any) => void,
 *   researchAuthWarning?: string,
 *   aiInsight?: { report?: any, show?: boolean, onFeedback?: (signal: string) => void, streaming?: boolean, accuracyGate?: any, onRetry?: any, onDismiss?: any },
 *   summary?: { expanded?: boolean, onToggle?: () => void } | null,
 *   archive?: { canShow?: boolean, items?: any[], selectedDate?: string, onSelect?: (date: string) => void, showDiagnosticEntries?: boolean, onShowDiagnosticEntriesChange?: (nextValue: boolean) => void, diagnosticCount?: number } | null,
 *   hitRate?: { canShow?: boolean, rows?: any[] } | null,
 *   crossPortfolioEvents?: any[],
 * }} props
 */
export function DailyReadyMetaStack({
  report = null,
  viewMode = 'retail',
  analysisHistory = [],
  autoConfirmState = null,
  showAutoConfirm = false,
  canRunAnalysis = true,
  actionState = {},
  ritualActions = {},
  onRunAnalysis,
  onResearch,
  researchAuthWarning = '',
  historyAction = null,
  aiInsight = null,
  summary = null,
  archive = null,
  crossPortfolioEvents = [],
}) {
  const effectiveActionState = actionState || {}
  const effectiveRitualActions = ritualActions || {}
  const canShowActions = Boolean(effectiveActionState.canShow)
  const aiInsightReport = aiInsight?.report || null
  const showHoldingActions = canShowActions && viewMode !== 'insider-compressed'

  return h(
    'div',
    { className: 'daily-ready-meta-stack' },
    h(AnalysisStageCard, { report }),
    h(RitualModeCard, { report, viewMode }),
    showAutoConfirm && h(AutoConfirmCard, { state: autoConfirmState }),
    h(SameDayDiffCard, {
      report,
      analysisHistory,
      viewMode,
    }),
    canShowActions &&
      h(WeeklyExportNarrativeCard, {
        key: 'weekly-export-meta',
        report,
      }),
    canShowActions &&
      hasItems(effectiveRitualActions.pillars) &&
      h(DailyPillars, { pillars: effectiveRitualActions.pillars }),
    showHoldingActions &&
      hasItems(effectiveRitualActions.holdingActions) &&
      h(DailyHoldingActions, { actions: effectiveRitualActions.holdingActions }),
    renderActionControls({
      actionState: effectiveActionState,
      showAutoConfirm,
      canRunAnalysis,
      onRunAnalysis,
      onResearch,
      researchAuthWarning,
      historyAction,
    }),
    aiInsight?.show &&
      h(AIInsightSection, {
        key: 'ai-report-meta',
        insight: aiInsightReport?.aiInsight,
        date: aiInsightReport?.date,
        time: aiInsightReport?.time,
        onFeedback: aiInsight.onFeedback,
        accuracyGate: aiInsight.accuracyGate || null,
        onRetry: aiInsight.onRetry || null,
        onDismiss: aiInsight.onDismiss || null,
        variant: 'report',
        streaming: Boolean(aiInsight.streaming),
      }),
    summary &&
      h(DailyReportSummary, {
        key: 'daily-summary-meta',
        report,
        expanded: Boolean(summary.expanded),
        onToggle: summary.onToggle,
      }),
    archive?.canShow &&
      h(DailyArchiveTimeline, {
        items: archive.items,
        selectedDate: archive.selectedDate,
        onSelect: archive.onSelect,
        showDiagnosticEntries: archive.showDiagnosticEntries,
        onShowDiagnosticEntriesChange: archive.onShowDiagnosticEntriesChange,
        diagnosticCount: archive.diagnosticCount,
      }),
    h(CrossPortfolioEventsSection, {
      key: 'daily-cross-portfolio-events-meta',
      events: crossPortfolioEvents,
    })
  )
}

export function DailyReadyMetaDisclosure(props) {
  return h(
    'details',
    {
      className: 'daily-ready-meta-disclosure',
      'data-testid': 'daily-ready-meta-disclosure',
    },
    h('summary', null, '查看儀式後設'),
    h(DailyReadyMetaStack, props)
  )
}

export default DailyReadyMetaDisclosure
