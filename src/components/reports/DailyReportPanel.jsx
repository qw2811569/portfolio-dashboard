// @ts-check
import { createElement as h, Fragment, useEffect, useMemo, useState } from 'react'
import { resolveDailyAccuracyGate } from '../../lib/accuracyGateUi.js'
import {
  isPrintableDailyReport,
  normalizeDailyPrintPayload,
  writeDailyPrintPayload,
} from '../../lib/dailyPrintPayload.js'
import { buildDailyEventCollections } from '../../lib/dailyAnalysisRuntime.js'
import { readReportTodayPnl, withTodayPnlCoverage } from '../../lib/dailyPnlAggregate.js'
import { isClosedEvent, toSlashDate } from '../../lib/eventUtils.js'
import { pfKey, readStorageValue } from '../../lib/portfolioUtils.js'
import {
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
} from '../../lib/reportUtils.js'
import { isReadableAuthSessionAvailable } from '../../lib/authSession.js'
import {
  redactMorningNoteForAggregateOnly,
  redactReportForAggregateOnly,
} from '../../lib/aggregateOnlyView.js'
import { getViewModeComplianceMessage, isViewModeEnabled } from '../../lib/viewModeContract.js'
import { composeDailyReportRitual } from '../../lib/dailyReportComposer.js'
import {
  DAILY_REPORT_USABLE_TIER,
  getReportUsableTier,
  isDiagnosticDailyReport,
  isFullUsableDailyReport,
  isExportableDailyReport,
  resolveReportSource,
} from '../../lib/dailyReportContract.js'
import {
  resolveOutdatedReportDay,
  resolveRuntimeDailyReport,
} from '../../lib/dailyReportRuntimeSelection.js'
import {
  DAILY_SURFACE_INTENT,
  selectDailyReportForSurface,
} from '../../lib/dailyReportSurfaceSelection.js'
import { sanitizeDailyReportForHoldings } from '../../lib/dailyReportVisibility.js'
import { readCanonicalCaptureModeFromWindow } from '../../hooks/useAppShellUiState.js'
import DailyReportStateRouter from './DailyReportStateRouter.jsx'
import { useDailyHitRateHistory } from './useDailyHitRateHistory.js'
import DailyRitualStateToggle from './DailyRitualStateToggle.jsx'
import { useDatasetStatus } from '../../hooks/useDatasetStatus.js'
import {
  appendKnowledgeFeedback,
  resolveDailyAnalysisErrorGate,
} from '../../lib/dailyReportHelpers.js'
import { resolvePartialPreviewRows } from './DailyPartialState.jsx'
import { parseNonNegativeCount, toNullableNumber } from '../../lib/numericUtils.js'
import { normalizeDailyHoldingsPriceIndex } from '../../lib/dailyHoldingsPriceIndex.js'
import { isFixedFormatDailyReport } from '../../lib/fixedClosingReport.js'
import {
  AI_NOT_CONFIGURED_CODE,
  AI_NOT_CONFIGURED_MESSAGE,
  isAiNotConfiguredError,
} from '../../lib/safeErrorMessage.js'

export { HoldingsChanges, AnomaliesSection, EventCorrelations } from './DailyReportSections.jsx'
export {
  EventAssessments,
  BrainAuditSection,
  NeedsReviewSection,
} from './DailyEventReviewSections.jsx'

// Re-export sub-components for backward-compat external imports.
// All extractions documented in commit log: `git log --grep="Phase 0.2 R"`.
export { ReviewGateCard } from './ReviewGateCard.jsx'
export { AnalyzingState } from './AnalyzingState.jsx'
export { MorningNoteSection } from './MorningNoteSection.jsx'
export { DailyAnalysisErrorSurface } from './DailyAnalysisCtas.jsx'
export { default as DailyPartialState } from './DailyPartialState.jsx'
export { default as DailyReadyState } from './DailyReadyState.jsx'
export { DailyReportSummary } from './DailyReportSummary.jsx'
export { AnalysisStageCard } from './AnalysisStageCard.jsx'
export { RitualModeCard } from './RitualModeCard.jsx'
export { WeeklyExportNarrativeCard } from './WeeklyExportNarrativeCard.jsx'
export { SameDayDiffCard } from './SameDayDiffCard.jsx'
export { AIInsightSection } from './AIInsightSection.jsx'

const DAILY_DEMO_STATES = new Set(['waiting', 'partial', 'ready'])

const DAILY_LIVE_REGION_STYLE = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0,0,0,0)',
  whiteSpace: 'nowrap',
  border: 0,
}

// DAILY LOCK 契約 10.3：report 與 previewCount 必須是畫面實際印出的那一份。
export function buildDailyLiveRegionMessage({
  report,
  ritualState,
  analyzing,
  analyzeStep,
  previewCount = 0,
  isErrorCardVisible = false,
} = {}) {
  if (isErrorCardVisible) return ''
  if (analyzing) return `AI 正在整理收盤資料：${analyzeStep || '準備中'}。`
  if (ritualState === 'waiting') return '目前沒有可顯示的最新收盤分析。'
  if (
    isFixedFormatDailyReport(report) ||
    String(report?.aiInsight || report?.insight || '').trim()
  ) {
    const reportDate = report?.date || report?.displayDate
    return reportDate ? `已有收盤分析：${reportDate}。` : '已有收盤分析。'
  }
  if (previewCount > 0) return `預覽事件共 ${previewCount} 件。`
  if (report) return '收盤分析目前沒有 AI 結論。'
  return '目前沒有可顯示的最新收盤分析。'
}

function normalizePdfCoverVariant(value) {
  return String(value || '')
    .trim()
    .toUpperCase() === 'D'
    ? 'D'
    : 'C'
}

function stagePolicyAllowsReady(stage = '') {
  return stage === 't1-confirmed'
}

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

function hasFundamentalEvidenceForBadge(report) {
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

function hasFinmindEvidenceForBadge(report) {
  const finmind = report?.finmind
  if (!finmind || typeof finmind !== 'object' || Array.isArray(finmind)) return false
  return Boolean(
    ['institutional', 'valuation', 'revenue', 'margin', 'balanceSheet', 'cashFlow'].some((key) =>
      hasNonEmptyArray(finmind[key])
    )
  )
}

function hasNewsEvidenceForBadge(report) {
  return Boolean(
    hasNonEmptyArray(report?.eventCorrelations) ||
    hasNonEmptyArray(report?.eventAssessments) ||
    hasNonEmptyArray(report?.previewEvents)
  )
}

function hasQuotaDegradedFinmindForBadge(report) {
  if (report?.sources?.finmind?.degradedMeta?.reason === 'quota-exceeded') return true
  if (report?.finmind?.degradedMeta?.reason === 'quota-exceeded') return true
  if (report?.finmindDegraded?.reason === 'quota-exceeded') return true
  if (report?.finmindConfirmation?.degradedReason === 'quota-exceeded') return true
  return (
    Array.isArray(report?.finmindConfirmation?.coverage) ? report.finmindConfirmation.coverage : []
  ).some((item) =>
    Object.values(item?.datasets || {}).some(
      (dataset) => dataset?.status === 'quota_degraded' || dataset?.reason === 'quota-exceeded'
    )
  )
}

function buildSourceCompleteness(report) {
  return {
    tier: getReportUsableTier(report),
    fundamentalsAvailable: hasFundamentalEvidenceForBadge(report),
    newsAvailable: hasNewsEvidenceForBadge(report),
    finmindAvailable: hasQuotaDegradedFinmindForBadge(report)
      ? 'degraded'
      : hasFinmindEvidenceForBadge(report),
    aiInsightAvailable: hasNonEmptyText(report?.aiInsight || report?.insight),
  }
}

function upgradeLegacyT1ReportContract(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report
  if (isFixedFormatDailyReport(report)) return report
  const signalMeta =
    report.stockSignalMeta && typeof report.stockSignalMeta === 'object'
      ? report.stockSignalMeta
      : null
  const isLegacySignalUpgrade = !signalMeta || signalMeta.source === 'legacy-upgrade'
  if (!isLegacySignalUpgrade || report.analysisStage !== 't1-confirmed') return report
  if (!hasNonEmptyText(report.aiInsight || report.insight) || report.aiError) return report

  // Audit Phase 2A (Codex A1 / Qwen A5) — previously this minted
  // `validCount: 1` so legacy reports with only `legacy-missing-ai`
  // placeholder rows got the FULL usable tier and exported with fake
  // "AI 補齊中" rows wearing success metadata. Drop the mint; keep
  // `analysisStatus: 'succeeded'` + `source: 'legacy-t1-compatible'`
  // so `hasGenuineAiStockSignals()` correctly excludes the source and
  // `getReportUsableTier()` routes the report to SUMMARY (insight
  // present, no genuine signals) instead of FULL.
  return {
    ...report,
    analysisStatus: 'succeeded',
    stockSignalMeta: {
      ...signalMeta,
      contractEnabled: signalMeta?.contractEnabled ?? false,
      targetCount: parseNonNegativeCount(signalMeta?.targetCount),
      validCount: parseNonNegativeCount(signalMeta?.validCount),
      source: signalMeta?.source || 'legacy-t1-compatible',
    },
  }
}

function getDailyDemoSearchParams() {
  if (typeof window === 'undefined') return new URLSearchParams()
  return new URLSearchParams(window.location.search || '')
}

// Per `docs/decisions/2026-05-08-canonical-visual-acceptance-charter.md` Tier 1:
// the 3-pill demo state toggle (WAITING / PARTIAL / READY) is now visible on
// every /daily render including production. The DAILY-PAGE-SPEC.md §1 originally
// said "正式版需移除", but user 2026-05-08 explicitly asked for it to stay
// always visible (「收盤要這三個按鈕你們是忘記了嗎」 · screenshot evidence).
// Spec conflict resolved per user · ratified in adversarial RCA round-log.md R7.
//
// Opt-out kept via `?dailyDemoToggle=0` URL param if any user wants it hidden.
function isDailyDemoToggleEnabled() {
  const params = getDailyDemoSearchParams()
  if (params.get('dailyDemoToggle') === '0') return false
  return true
}

// `?dailyDemoState=` URL deep-link is honored in all environments (production
// included) for design QA on the live VM. As of PR #49 (2026-05-08), the
// 3-pill toggle UI itself is also visible in production by default per user
// mandate, with `?dailyDemoToggle=0` opt-out via `isDailyDemoToggleEnabled()`
// above. URL state and toggle UI are independent channels: state can be
// deep-linked even when the toggle UI is opted out.
function getInitialDailyDemoState() {
  const state = getDailyDemoSearchParams().get('dailyDemoState')
  return DAILY_DEMO_STATES.has(state) ? state : null
}

// Phase 6.6 R3 fix #1 (Charter P3 triangulated P0 · user-flagged
// "前一天看不到"): `?date=YYYY-MM-DD` URL deep-link was completely
// ignored by the frontend SPA router. Live test (Charter P3 R1 Qwen
// Section C.2) confirmed every date parameter rendered the same
// default report. This helper extracts the date param on mount so
// `selectedArchiveDate` initial state honors the deep-link contract.
//
// Accepts both `YYYY-MM-DD` and `YYYY/MM/DD` formats (the archive
// uses `YYYY/MM/DD` internally; canonical URL form is hyphenated
// per ISO 8601). Returns empty string when missing or malformed —
// existing archive selection treats empty string as "no selection",
// which falls back to today's report (existing behavior preserved
// when no `?date=` is given).
// Exported for direct unit testing of the URL `?date=` parser (Codex R3
// PR #215 P1 — covers parsing edge cases that the regex alone permits).
export function getInitialSelectedArchiveDate() {
  if (typeof window === 'undefined') return ''
  const raw = getDailyDemoSearchParams().get('date')
  if (!raw) return ''
  const trimmed = String(raw).trim()
  if (!trimmed) return ''
  const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (!match) return ''
  const [, yearStr, monthStr, dayStr] = match
  // Phase 6.6 R3 fix #1 + R3.1 (Codex R3 PR #215 P1): the regex alone
  // permits structurally-correct but semantically-invalid dates like
  // `2026-13-45` or `2026/00/01`. Range-validate to reject impossible
  // months (1-12) and days (1-31). Day-vs-month-length validation is
  // intentionally skipped — the archive lookup is a string equality
  // match against actual report dates, so a `2026/02/30` request will
  // simply not find any archived report (silent fallback to today)
  // rather than crash. The range check below catches the egregious
  // out-of-band values that look like data-entry typos.
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return ''
  if (!Number.isInteger(month) || month < 1 || month > 12) return ''
  if (!Number.isInteger(day) || day < 1 || day > 31) return ''
  return `${yearStr}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`
}

function resolvePortfolioFloatPct(dailyReport) {
  const report = dailyReport && typeof dailyReport === 'object' ? dailyReport : {}
  if (readReportTodayPnl(report).isUnavailable) return null
  return toNullableNumber(report.totalTodayPnlPct ?? report.todayTotalPnlPct)
}

function resolvePersistedAnalysisHistory(portfolioId) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  if (!normalizedPortfolioId || typeof localStorage === 'undefined') return []
  return normalizeAnalysisHistoryEntries(
    readStorageValue(pfKey(normalizedPortfolioId, 'analysis-history-v1'))
  )
}

function getDiagnosticArchiveStorageKey(portfolioId) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  return normalizedPortfolioId ? `pf-${normalizedPortfolioId}-show-diagnostic-archive` : ''
}

function readShowDiagnosticArchive(portfolioId) {
  const key = getDiagnosticArchiveStorageKey(portfolioId)
  if (!key || typeof localStorage === 'undefined') return false
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage preference read is best-effort and must not block report rendering.
  try {
    return localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

function writeShowDiagnosticArchive(portfolioId, nextValue) {
  const key = getDiagnosticArchiveStorageKey(portfolioId)
  if (!key || typeof localStorage === 'undefined') return
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage preference write is best-effort and must not block report rendering.
  try {
    localStorage.setItem(key, nextValue ? 'true' : 'false')
  } catch {
    // best-effort debug preference
  }
}

function normalizeArchiveDateKey(value) {
  return String(value || '')
    .trim()
    .replace(/-/g, '/')
}

/**
 * Main Daily Report Panel
 */
export function DailyReportPanel({
  morningNote,
  dailyReport,
  analysisHistory = [],
  analysisHistoryStatus = null,
  historyReadings = null,
  historyServerToday = null,
  lastClosedTradingDay = null,
  todayTradingDay = null,
  analyzing,
  analyzeStep,
  dailyExpanded,
  setDailyExpanded,
  runDailyAnalysis,
  manualAnalysisEnabled = true,
  canRunAnalysis = true,
  newsEvents,
  setTab,
  setExpandedNews,
  maybeAutoConfirmDailyReport,
  // A7 deep-link consumer (Codex Round 5 hardening, 2026-05-10 audit):
  // expandedStock is now wired to DailyReadyState → StockBreakdownSection so
  // 「交給收盤分析」 actually focuses the right stock card.
  expandedStock = null,
  setExpandedStock: _setExpandedStock,
  strategyBrain: _strategyBrain,
  staleStatus = 'fresh',
  staleStatusScope = 'report',
  operatingContext = null,
  viewMode = 'retail',
  // v2 handoff §3.7 — inputs for the daily PDF export bridge. The
  // payload writer hands these to the print page so it can render
  // the user's actual portfolio + report instead of the static
  // mockup fallback.
  holdings = [],
  watchlist = [],
  tradeLog = [],
  totalVal = 0,
  weeklyHitRate = null,
  weeklyHitRateBreakdown = null,
  portfolioFloat = null,
  portfolioFloatPct = null,
  portfolioFloatIsIntraday = false,
  marketSnapshot = null,
  previewEvents = [],
  weeklyAccountability = null,
  countdownToOpenMs = null,
  yesterdayReport = null,
  onAddTradeClick = null,
  onViewYesterday = null,
  onDelayAnalysis = null,
  onPreviewReport = null,
  portfolioName = '',
  crossPortfolioEvents = [],
  holdingsPriceIndexState = null,
}) {
  const portfolioId = operatingContext?.portfolio?.id
  const hitHistory = useDailyHitRateHistory(historyReadings, portfolioId, historyServerToday)
  const [autoConfirmState, setAutoConfirmState] = useState(null)
  // Phase 6.6 R3 fix #1: initialize from `?date=` URL param so deep-links
  // like `/daily?date=2026-05-22` actually select the archived report
  // instead of silently falling back to today.
  const [selectedArchiveDate, setSelectedArchiveDate] = useState(getInitialSelectedArchiveDate)
  const [showDiagnosticArchive, setShowDiagnosticArchive] = useState(() =>
    readShowDiagnosticArchive(portfolioId)
  )
  const [researchAuthWarning, setResearchAuthWarning] = useState('')
  const [demoStateOverride, setDemoStateOverride] = useState(getInitialDailyDemoState)
  const [dailyDemoToggleEnabled] = useState(isDailyDemoToggleEnabled)
  // §3.7 — 'idle' | 'writing' | 'error' · drives the inline retry banner
  // when localStorage write fails.
  const [pdfExportStatus, setPdfExportStatus] = useState('idle')
  const [pdfExportReason, setPdfExportReason] = useState(null)
  const [pdfBlockedEntry, setPdfBlockedEntry] = useState(null)
  const [pdfCoverVariant, setPdfCoverVariant] = useState('C')
  const [manualAiNotice, setManualAiNotice] = useState('')

  // Audit Phase 2B R3 (Codex R2 P2 #1) — the benchmark gate state +
  // derivation moved below `exportDailyReport` so the effect can key
  // off the visible/exported report's stage, not the panel head's.
  // Previously the effect early-returned when `dailyReport.analysisStage
  // !== 't1-confirmed'`, so selecting a t1 archive while today's head
  // is t0-preliminary never started the timeout — `benchmarkPending`
  // stayed true and the archive PDF button stayed disabled.
  const BENCHMARK_GATE_TIMEOUT_MS = 1200
  const [expiredGateSelection, setExpiredGateSelection] = useState(null)
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const isInsiderCompressed = !showHoldingsRows
  const effectiveDailyReport = useMemo(
    () => (showHoldingsRows ? dailyReport : redactReportForAggregateOnly(dailyReport)),
    [dailyReport, showHoldingsRows]
  )
  const effectiveMorningNote = useMemo(
    () => (showHoldingsRows ? morningNote : redactMorningNoteForAggregateOnly(morningNote)),
    [morningNote, showHoldingsRows]
  )
  const effectiveYesterdayReport = useMemo(
    () => (showHoldingsRows ? yesterdayReport : redactReportForAggregateOnly(yesterdayReport)),
    [showHoldingsRows, yesterdayReport]
  )
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const complianceNote = isInsiderCompressed
    ? '這是合規壓縮版 · 僅保留組合層級觀察 · 不顯示個股細節'
    : getViewModeComplianceMessage(viewMode, operatingContext?.portfolioLabel || '')

  const liveNeedsReview = buildDailyEventCollections({
    newsEvents,
    isClosedEvent,
    changes: [],
    today: toSlashDate(),
  }).needsReview
  const hasPendingReview = Array.isArray(liveNeedsReview) && liveNeedsReview.length > 0
  const resolvedHistoryState = useMemo(() => {
    const sourceMap = new Map()
    const normalized = Array.isArray(analysisHistory)
      ? normalizeAnalysisHistoryEntries(analysisHistory, {
          onNormalized: (norm, raw) => {
            if (norm && typeof norm === 'object') sourceMap.set(norm, raw)
          },
        })
      : []
    const base =
      normalized.length > 0
        ? normalized
        : effectiveDailyReport
          ? resolvePersistedAnalysisHistory(portfolioId)
          : normalized
    if (normalized.length === 0) {
      base.forEach((entry) => {
        if (entry && typeof entry === 'object') sourceMap.set(entry, entry)
      })
    }
    if (showHoldingsRows) return { history: base, sourceMap }
    const redacted = base.map((item) => {
      const next = redactReportForAggregateOnly(item)
      if (next && typeof next === 'object') {
        sourceMap.set(next, sourceMap.get(item) ?? item)
      }
      return next
    })
    return { history: redacted, sourceMap }
  }, [analysisHistory, effectiveDailyReport, portfolioId, showHoldingsRows])
  const resolvedAnalysisHistory = resolvedHistoryState.history
  const runtimeDailyState = useMemo(() => {
    const localMap = new Map(resolvedHistoryState.sourceMap)
    if (effectiveDailyReport && typeof effectiveDailyReport === 'object') {
      localMap.set(effectiveDailyReport, dailyReport)
    }
    if (dailyReport && typeof dailyReport === 'object') {
      localMap.set(dailyReport, dailyReport)
    }
    const trackNormalize = (entry) => {
      const normalized = normalizeDailyReportEntry(entry)
      if (normalized && typeof normalized === 'object') {
        localMap.set(normalized, resolveReportSource(entry, localMap) ?? entry)
      }
      return normalized
    }
    const selected =
      resolveRuntimeDailyReport({
        dailyReport: effectiveDailyReport,
        history: resolvedAnalysisHistory,
        normalizeDailyReportEntry: trackNormalize,
      }) || effectiveDailyReport
    const rawSource =
      selected && typeof selected === 'object'
        ? (resolveReportSource(selected, localMap) ?? null)
        : null
    return { report: selected, rawSource }
  }, [dailyReport, effectiveDailyReport, resolvedAnalysisHistory, resolvedHistoryState.sourceMap])
  const selectedRuntimeDailyReport = runtimeDailyState.report
  const panelDailyReport = useMemo(() => {
    const sanitized = sanitizeDailyReportForHoldings(
      upgradeLegacyT1ReportContract(selectedRuntimeDailyReport),
      holdings,
      {
        allowUnknownWhenEmpty: true,
      }
    )
    return showHoldingsRows ? sanitized : redactReportForAggregateOnly(sanitized)
  }, [holdings, selectedRuntimeDailyReport, showHoldingsRows])
  // Phase 4A-ext F2 R4 (Codex R3 P1 + P2) — pre-filter the archive
  // date before composer call. The composer derives `dailyRitual.state`,
  // `canShowActions`, `hero.text`, and `copyText` from whichever
  // report it picks. If we let it pick an UNUSABLE archive over a FULL
  // panel, the user loses READY affordances (state demotes to PARTIAL)
  // even though `visibleRitualReport` correctly falls back to panel.
  // Similarly, when `isInsiderCompressed`, letting the composer route
  // through the selected archive leaks archive narrative into
  // `dailyRitual.hero.text` and `copyText` (which feed the legacy
  // fallback's `DailyHero` and clipboard summary).
  //
  // R4 fix: compute `effectiveArchiveDate` as `''` when the candidate
  // is UNUSABLE OR when in compressed mode. Composer then picks panel
  // for all derived state. The archive timeline UI still receives the
  // raw `selectedArchiveDate` for its own selection display.
  const candidateArchiveReport = useMemo(() => {
    if (!selectedArchiveDate) return null
    if (!Array.isArray(resolvedAnalysisHistory)) return null
    // Charter P3 batch 2 R2 (Codex R1 P1): the archive picker normalizes dates
    // to slash form before comparing, but raw history rows can be ISO-hyphenated
    // (`2026-05-22`). Without normalization here, a click on the slash-form
    // button silently dropped to no-match → composer kept rendering today →
    // user clicked and nothing happened. Normalize both sides to slash.
    const normalizeDate = (value) =>
      String(value || '')
        .trim()
        .replace(/-/g, '/')
    const normalizedSelected = normalizeDate(selectedArchiveDate)
    return resolvedAnalysisHistory.find(
      (item) =>
        item &&
        (normalizeDate(item.date) === normalizedSelected ||
          normalizeDate(item.marketDate) === normalizedSelected)
    )
  }, [resolvedAnalysisHistory, selectedArchiveDate])
  const candidateArchiveUsable = useMemo(() => {
    if (!candidateArchiveReport) return false
    if (getReportUsableTier(candidateArchiveReport) !== DAILY_REPORT_USABLE_TIER.UNUSABLE) {
      return true
    }
    return showDiagnosticArchive && isDiagnosticDailyReport(candidateArchiveReport)
  }, [candidateArchiveReport, showDiagnosticArchive])
  const effectiveArchiveDate =
    isInsiderCompressed || !candidateArchiveUsable ? '' : selectedArchiveDate
  const diagnosticArchiveCount = useMemo(() => {
    const seenDates = new Set()
    return [panelDailyReport, ...resolvedAnalysisHistory].reduce((count, report) => {
      if (!isDiagnosticDailyReport(report)) return count
      const date = normalizeArchiveDateKey(report.date || report.marketDate || report.displayDate)
      const key = date || report.id || `${count}`
      if (seenDates.has(key)) return count
      seenDates.add(key)
      return count + 1
    }, 0)
  }, [panelDailyReport, resolvedAnalysisHistory])
  const dailyRitual = useMemo(
    () =>
      composeDailyReportRitual(
        {
          dailyReport: panelDailyReport,
          analysisHistory: resolvedAnalysisHistory,
          holdings,
          selectedDate: effectiveArchiveDate,
          hitHistoryProjection: hitHistory.projection || { rows: [] },
          isStreaming: analyzing,
        },
        { excludeDiagnostic: !showDiagnosticArchive }
      ),
    [
      analyzing,
      holdings,
      panelDailyReport,
      resolvedAnalysisHistory,
      effectiveArchiveDate,
      hitHistory.projection,
      showDiagnosticArchive,
    ]
  )
  const selectedRitualReport = dailyRitual.report || panelDailyReport
  const dailyPanelStaleStatus =
    staleStatusScope === 'holdings' && selectedRitualReport?.analysisStage === 't1-confirmed'
      ? 'fresh'
      : staleStatus
  const selectedDiagnosticRitualReport = Boolean(
    showDiagnosticArchive && isDiagnosticDailyReport(selectedRitualReport)
  )
  // Audit Phase 2B B1 (Codex enumeration) — archive selection changes
  // the user-visible report via `selectedRitualReport`, but the export
  // path previously serialized `panelDailyReport`. User saw report A,
  // exported report B. Fix: tie export to whatever is currently
  // rendered. `panelDailyReport ?? dailyReport` remains as the
  // fallback when no archive ritual is active.
  //
  // Codex R3 (deferred from Phase 2A) — `dailyAccuracyGate` also has
  // to reflect the rendered report so the gate banner + PDF block
  // match the archive being viewed instead of the panel head.
  const exportDailyReport = selectedRitualReport ?? panelDailyReport ?? effectiveDailyReport
  // PD-80 P1 + M1/O5: Export directly from the unsanitized raw source object recorded when the
  // displayed report was built — never search candidate arrays by metadata fields.
  const rawExportResolution = useMemo(() => {
    if (!exportDailyReport || typeof exportDailyReport !== 'object') {
      return { report: null, notFound: true }
    }
    const toDateKey = (r) =>
      String(r?.marketDate || r?.displayDate || r?.date || '')
        .trim()
        .replace(/-/g, '/')
        .slice(0, 10)
    const exportDate = toDateKey(exportDailyReport)
    if (!exportDate) return { report: null, notFound: true }

    const sourceKey = dailyRitual.sourceReport ?? exportDailyReport
    let rawSource = null
    if (sourceKey === panelDailyReport) {
      rawSource = runtimeDailyState.rawSource
    } else if (resolvedHistoryState.sourceMap.has(sourceKey)) {
      rawSource = resolvedHistoryState.sourceMap.get(sourceKey)
    } else if (sourceKey === effectiveDailyReport || sourceKey === dailyReport) {
      rawSource = dailyReport
    }
    if (!rawSource || typeof rawSource !== 'object') {
      return { report: null, notFound: true }
    }
    const rawDate = toDateKey(rawSource)
    if (!rawDate || rawDate !== exportDate) {
      return { report: null, notFound: true }
    }
    const source = upgradeLegacyT1ReportContract(rawSource)
    const filtered = !showHoldingsRows
      ? redactReportForAggregateOnly(withTodayPnlCoverage(source))
      : sanitizeDailyReportForHoldings(
          source,
          Array.isArray(source?.changes) ? source.changes : [],
          {
            allowUnknownWhenEmpty: true,
          }
        )
    return { report: filtered, notFound: false }
  }, [
    dailyReport,
    dailyRitual.sourceReport,
    effectiveDailyReport,
    exportDailyReport,
    panelDailyReport,
    resolvedHistoryState.sourceMap,
    runtimeDailyState.rawSource,
    showHoldingsRows,
  ])
  const rawExportDailyReport = rawExportResolution.report
  const exportSurfaceTodayKey = String(
    (isFixedFormatDailyReport(exportDailyReport) && todayTradingDay) ||
      panelDailyReport?.marketDate ||
      panelDailyReport?.displayDate ||
      panelDailyReport?.date ||
      effectiveDailyReport?.marketDate ||
      effectiveDailyReport?.displayDate ||
      effectiveDailyReport?.date ||
      ''
  )
    .replace(/-/g, '/')
    .slice(0, 10)
  const exportSurfaceDateKey = String(
    exportDailyReport?.marketDate || exportDailyReport?.displayDate || exportDailyReport?.date || ''
  )
    .replace(/-/g, '/')
    .slice(0, 10)
  const isPastArchiveExport = Boolean(
    exportSurfaceDateKey && exportSurfaceTodayKey && exportSurfaceDateKey !== exportSurfaceTodayKey
  )
  const dailyAccuracyGate = useMemo(
    () =>
      resolveDailyAccuracyGate({
        report: selectedRitualReport,
        staleStatus,
        staleStatusScope,
        viewMode,
        autoConfirmState,
      }),
    [autoConfirmState, selectedRitualReport, staleStatus, staleStatusScope, viewMode]
  )
  // Audit Phase 2B R3 (Codex R2 P2 #1) — benchmark gate effect now
  // keys off the visible/exported report's stage and identity, not
  // the raw `dailyReport` prop. PD-80: also run the 1200ms timeout for
  // past archive exports (including past preliminary fixed closing reports).
  const exportReportStage = String(exportDailyReport?.analysisStage || '').trim()
  const benchmarkGateReportKey = `${String(exportDailyReport?.id ?? '').trim()}|${exportSurfaceDateKey}`
  const benchmarkStatus = holdingsPriceIndexState?.status || 'idle'
  const isBenchmarkWaiting = benchmarkStatus === 'idle' || benchmarkStatus === 'loading'
  const shouldRunBenchmarkGate = exportReportStage === 't1-confirmed' || isPastArchiveExport
  const benchmarkSelectionKey = `${portfolioId}|${benchmarkGateReportKey}|${exportReportStage}|${isPastArchiveExport}`
  const pdfExportScopeKey = [
    String(portfolioId ?? '').trim(),
    String(viewMode ?? '').trim(),
    String(exportDailyReport?.id ?? '').trim(),
    String(exportSurfaceDateKey || '').trim(),
    exportReportStage,
    String(exportDailyReport?.generatedAt ?? '').trim(),
  ].join('|')
  const isBlockedUrlCurrent =
    Boolean(pdfBlockedEntry?.url) && pdfBlockedEntry.scopeKey === pdfExportScopeKey
  const isStalePopupBlocked = pdfExportReason === 'popup-blocked' && !isBlockedUrlCurrent
  const effectivePdfBlockedUrl = isBlockedUrlCurrent ? pdfBlockedEntry.url : null
  const effectivePdfExportReason = isStalePopupBlocked ? null : pdfExportReason
  const effectivePdfExportStatus = isStalePopupBlocked ? 'idle' : pdfExportStatus
  useEffect(() => {
    if (!shouldRunBenchmarkGate || !isBenchmarkWaiting) return undefined
    const activeKey = benchmarkSelectionKey
    const t = setTimeout(() => {
      setExpiredGateSelection(activeKey)
    }, BENCHMARK_GATE_TIMEOUT_MS)
    return () => {
      clearTimeout(t)
      setExpiredGateSelection(null)
    }
  }, [benchmarkSelectionKey, isBenchmarkWaiting, shouldRunBenchmarkGate])
  const benchmarkGateExpired =
    shouldRunBenchmarkGate && isBenchmarkWaiting && expiredGateSelection === benchmarkSelectionKey
  const benchmarkPending = !benchmarkGateExpired && isBenchmarkWaiting
  const printGateBenchmarkStatus = benchmarkPending
    ? 'loading'
    : benchmarkStatus === 'ready' ||
        benchmarkStatus === 'unavailable' ||
        benchmarkStatus === 'error'
      ? benchmarkStatus
      : 'timeout'
  // Feedback handler - stores to localStorage
  function handleFeedback(signal) {
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: feedback signal best-effort to localStorage; don't break UI on storage fail
    try {
      const feedbackReport = selectedRitualReport ?? dailyReport
      if (!feedbackReport?.id) return
      appendKnowledgeFeedback({
        analysisId: feedbackReport.id,
        signal,
        date: feedbackReport.date,
        injectedKnowledgeIds: Array.isArray(feedbackReport.injectedKnowledgeIds)
          ? feedbackReport.injectedKnowledgeIds
          : [],
      })
    } catch {
      // silent fail
    }
  }
  // Phase 4A-ext F2 (Codex + Qwen design consensus) — UI-facing report
  // source. Pre-F2 the panel passed `panelDailyReport` to WAITING/PARTIAL
  // but `selectedRitualReport` to READY; when the user navigated archive,
  // the READY status pill date drifted from the panel head while
  // WAITING/PARTIAL stayed on the live panel report. F2 unifies the
  // visible source so all 3 surfaces show the same date/time/status.
  //
  // Per Codex revision: `getReportUsableTier !== UNUSABLE` (not the
  // FULL-only `isFullUsableDailyReport`) — PARTIAL must accept SUMMARY
  // / DATA_ONLY archives. Per Codex insider-compressed boundary:
  // WAITING/PARTIAL receive `null` instead of the report when compressed.
  //
  // Phase 4A-ext F2 R2 (Codex R1 P2 #1 consistency fix) — `dataSectionReport`
  // also gets the UNUSABLE fallback so source badges + data section
  // never display an archive while the state surface shows panel.
  //
  // F2 leaves `panelDailyReport` intact for live-report side effects
  // (composer input, sanitization, aiError surfaces, retry, PDF slot).
  const selectedUsableRitualReport =
    selectedRitualReport &&
    (getReportUsableTier(selectedRitualReport) !== DAILY_REPORT_USABLE_TIER.UNUSABLE ||
      selectedDiagnosticRitualReport)
      ? selectedRitualReport
      : null
  const visibleRitualReport = selectedUsableRitualReport || panelDailyReport || null
  const dailyAnalysisErrorReport = selectedDiagnosticRitualReport
    ? selectedRitualReport
    : panelDailyReport
  const stateSurfaceReport = isInsiderCompressed ? null : visibleRitualReport
  const dataSectionReport = visibleRitualReport
  // (Phase 4A-ext F2 derivation lives at line ~642 above; this comment
  // anchor stays so future grep finds the call sites.)
  const dataSectionCrossPortfolioEvents = useMemo(() => {
    if (Array.isArray(dataSectionReport?.crossPortfolioEvents)) {
      return dataSectionReport.crossPortfolioEvents
    }
    if (dataSectionReport?.id && dataSectionReport.id === panelDailyReport?.id) {
      return Array.isArray(crossPortfolioEvents) ? crossPortfolioEvents : []
    }
    return []
  }, [crossPortfolioEvents, dataSectionReport, panelDailyReport?.id])
  const sourceCompleteness = useMemo(
    () => buildSourceCompleteness(dataSectionReport),
    [dataSectionReport]
  )
  // Wave 6.3c · poll /api/status-datasets so the timeline strip can show
  // per-dataset readiness without each consumer fetching independently.
  const datasetStatus = useDatasetStatus()
  const selectedRitualDate = selectedArchiveDate || dailyRitual.hero.date
  // Audit Phase 2B R2 (Codex R1 P1) — all routing checks must use the
  // CURRENTLY-VISIBLE report, not the panel head. Otherwise the user
  // selects a t1-confirmed archive while today's head is t0-preliminary
  // and the panel forces the archive into partial state. Same pattern
  // applies to the dismissal-key fingerprint: keying it to the panel
  // head means dismissing one gate suppresses a same-reason gate on
  // any archive.
  //
  // Audit Phase 2B R3 (Codex R2 P2 #2) — `selectedRitualReport` already
  // falls back to `panelDailyReport` (line 605). A separate fallback
  // chain here is loose: a selected report with `analysisStage: ''`
  // or `null` would silently borrow the head stage. Strict read keeps
  // the invariant explicit — selected report stage only. Empty stage
  // fails closed as non-ready (correct: if we can't tell the stage,
  // don't grant the ready surface).
  const selectedReportStage = String(selectedRitualReport?.analysisStage || '').trim()
  // HF-4: read preliminary state from composer (single source of truth). Falls
  // back to the selected panel report when the composer hasn't computed a stage yet.
  const isPreliminaryReport =
    dailyRitual.isPreliminaryReport || selectedReportStage === 't0-preliminary'
  const dailyAccuracyGateReportKey =
    selectedRitualReport?.id || selectedRitualReport?.date || selectedRitualReport?.marketDate || ''
  const dailyAccuracyGateKey = dailyAccuracyGate
    ? [dailyAccuracyGate.resource, dailyAccuracyGate.reason, dailyAccuracyGateReportKey]
        .filter(Boolean)
        .join(':')
    : ''
  const [dismissedAccuracyGateKey, setDismissedAccuracyGateKey] = useState('')
  const showDailyAccuracyGate = Boolean(
    dailyAccuracyGate && dismissedAccuracyGateKey !== dailyAccuracyGateKey
  )
  const effectiveDailyState = demoStateOverride || dailyRitual.state
  const readyStageAllowed = stagePolicyAllowsReady(selectedReportStage)
  const stageBlockedReadyState = Boolean(
    selectedRitualReport && effectiveDailyState === 'ready' && !readyStageAllowed
  )
  const routedDailyState = stageBlockedReadyState ? 'partial' : effectiveDailyState
  const isDailyWaiting = routedDailyState === 'waiting'
  const isDailyPartial =
    routedDailyState === 'partial' || (!demoStateOverride && dailyRitual.isPartialPendingAnalysis)
  const isDailyReady = Boolean(
    selectedRitualReport &&
    routedDailyState === 'ready' &&
    dailyRitual.canShowArchive &&
    dailyRitual.canShowActions &&
    isFullUsableDailyReport(selectedRitualReport) &&
    readyStageAllowed
  )
  // 報讀只說畫面上有的東西：錯誤卡只在非 waiting 且不走準確性閘門卡時印出；
  // 預覽事件只有 partial／partial-gate 會印。
  const isErrorCardVisible = Boolean(
    !isDailyWaiting &&
    dailyAnalysisErrorReport?.aiError &&
    !resolveDailyAnalysisErrorGate(dailyAnalysisErrorReport.aiError)
  )
  const isPartialSurface = !isDailyWaiting && isDailyPartial && !analyzing
  const nextLiveMessage = buildDailyLiveRegionMessage({
    report: visibleRitualReport,
    ritualState: dailyRitual.state,
    analyzing,
    analyzeStep,
    previewCount: isPartialSurface
      ? resolvePartialPreviewRows(stateSurfaceReport, isInsiderCompressed ? [] : previewEvents)
          .length
      : 0,
    isErrorCardVisible,
  })
  const [liveMessage, setLiveMessage] = useState(nextLiveMessage)
  useEffect(() => {
    const timer = setTimeout(() => setLiveMessage(nextLiveMessage), 400)
    return () => clearTimeout(timer)
  }, [nextLiveMessage])
  // 2026-06-09 dogfood fix · user-reported blocker:
  // The old gate used `isFullUsableDailyReport` which only accepted FULL tier.
  // Past archives that never reached FULL (3 of 6 selectable dates on jcv-dev
  // 2026-06-09 were SUMMARY = "PARTIAL · M/D") were permanently blocked from
  // PDF export. User explicit contract: "過往的收盤分析也不能輸出 PDF 是
  // 怎麼回事" — past archives with aiInsight must be exportable. SUMMARY
  // tier has aiInsight (just no genuine per-stock AI signals), enough to
  // render a meaningful PDF. DATA_ONLY and UNUSABLE stay blocked because
  // a PDF with zero AI commentary would be a confusing artifact.
  const exportReportIsExportable = isExportableDailyReport(exportDailyReport)
  // Audit Phase 2A R2 (Codex P1 #3) — block PDF export when the daily
  // accuracy gate fires for a TRUST reason. Previously a report with
  // `accuracyDebriefAudit: { provided: true, complied: false }` or
  // conviction overflow showed a gate in the panel but the export
  // button still wrote a clean-looking PDF rendering the gated AI
  // narrative. The static print renderer cannot read the gate, so the
  // decision must happen at the dispatch site.
  //
  // We scope this block to trust-layer reasons only. `stale-data` (t0
  // preliminary) reports are blocked separately by the strict full +
  // t1-confirmed export gate below.
  //
  // Audit Phase 2A R4 (Qwen R2 P2) — extend block to two more reasons:
  //   - `prompt-injection-detected`: AI narrative may contain attacker-
  //     injected content; distributing as PDF spreads compromised text.
  //   - `insider-compliance`: insider action cues are present and being
  //     compressed in the UI; full PDF export has legal/compliance risk.
  // Other reasons (`quota-exceeded`, `api-timeout`, `auth-required`)
  // are already implicitly blocked because tier resolution returns
  // UNUSABLE without `aiInsight`, so `canExportDailyPdf` is false via
  // the upstream tier guard.
  const trustGateBlocksExport =
    dailyAccuracyGate?.reason === 'accuracy-debrief-ignored' ||
    dailyAccuracyGate?.reason === 'conviction-gate-failed' ||
    dailyAccuracyGate?.reason === 'prompt-injection-detected' ||
    dailyAccuracyGate?.reason === 'insider-compliance'
  // 2026-06-03 W2 (Codex pre-flight §Step 4): surface selector tells us
  // whether a cross-date archive PDF is safe (`isExportable`) and gives
  // a stable `exportBlockReason` for the UI. Compose with the existing
  // panel-level gates (ritual state, trust gate); `benchmarkPending` is
  // a separate transient dispatch gate inside `handleExportPdf`.
  //
  // The "today" anchor for cross-date detection is the PANEL's currently
  // shown report (`panelDailyReport`) — NOT the raw `dailyReport` prop.
  // When runtime selection promotes a newer history report (e.g. stale
  // 04/15 prop + fresh 05/15 history), both anchors land on the panel's
  // resolved date, so no false-positive block fires. Block only fires
  // when the user explicitly picks an archive date that differs from
  // the panel head, matching W2's actual archive selection semantics.
  //
  // Decision doc: docs/decisions/2026-06-03-daily-surface-selector.md
  const printHoldingsPriceIndex = useMemo(
    () =>
      normalizeDailyHoldingsPriceIndex({
        state: holdingsPriceIndexState,
        reportDateKey:
          exportDailyReport?.marketDate ||
          exportDailyReport?.displayDate ||
          exportDailyReport?.date,
        portfolioId,
        gateStatus: printGateBenchmarkStatus,
      }),
    [holdingsPriceIndexState, exportDailyReport, portfolioId, printGateBenchmarkStatus]
  )
  const exportSurfaceResult = useMemo(
    () =>
      selectDailyReportForSurface(DAILY_SURFACE_INTENT.EXPORT_PDF, {
        dailyReport: exportDailyReport,
        history: resolvedAnalysisHistory,
        todayDateKey: exportSurfaceTodayKey,
        dateKey: exportSurfaceDateKey,
        portfolioId,
        portfolioName,
        holdings,
        totalVal,
        viewMode,
        holdingsPriceIndex: printHoldingsPriceIndex,
        analysisHistory: resolvedAnalysisHistory,
      }),
    [
      exportDailyReport,
      exportSurfaceDateKey,
      exportSurfaceTodayKey,
      holdings,
      portfolioId,
      portfolioName,
      printHoldingsPriceIndex,
      resolvedAnalysisHistory,
      totalVal,
      viewMode,
    ]
  )
  const surfaceExportBlockReason = exportSurfaceResult.exportBlockReason
  // 2026-06-09 dogfood fix · user-reported blocker:
  // Pre-fix the gate added `dailyRitual.state !== 'waiting'` so any access
  // before the next 08:30 ritual window (which includes the entire 13:30 →
  // next-day 08:30 nightly stretch) silently disabled the PDF export even
  // when the underlying report was already FULL. User's stated contract:
  // "before next market open, the user should always be able to view
  // 收盤分析 or export PDF; weekends just delay the next open." Drop the
  // time-window gate — keep the report-substance gates (FULL tier, stage
  // policy, trust gate, surface selector) so we never export an unfit
  // report, but allow late-night / weekend access whenever the substance
  // is actually ready.
  // 2026-06-09 dogfood follow-up to PR #412:
  // PR #412 relaxed `exportReportIsExportable` to accept SUMMARY tier so past
  // PARTIAL archives become eligible. But `stagePolicyAllowsReady` still
  // required the report's analysisStage to equal 't1-confirmed'. Past
  // archives stuck at 't0-preliminary' (AI step never finalized) failed this
  // check → canExportDailyPdf still false → button never rendered. For
  // cross-date archives (the user is exporting a past day, not today), the
  // stage rank is frozen — there is no "wait for t1" path anymore. Relax
  // the stage gate for those past-archive cases. Today's report still
  // requires t1-confirmed so live in-progress reports don't surface a
  // half-finished PDF.
  const canExportDailyPdf = Boolean(
    exportDailyReport &&
    exportReportIsExportable &&
    (stagePolicyAllowsReady(exportReportStage) || isPastArchiveExport) &&
    !trustGateBlocksExport &&
    exportSurfaceResult.isExportable
  )
  // Phase 6.6 R3 fix #3 (Charter P3 P1 · Qwen R2 NEW-2 + Codex R2 NEW-1):
  // When the user explicitly pins the PARTIAL surface via
  // `?dailyDemoState=partial`, do NOT route through the accuracy-blocked
  // path. Pre-R3 the accuracy gate forced `DailyReadyState` to render
  // even though `routedDailyState === 'partial'`, creating a DOM
  // state/content mismatch and making the actual `DailyPartialState`
  // component (with its CTA buttons + countdown + step cards)
  // unreachable for design QA / dogfood / Playwright testing.
  //
  // Production users who stumble into a partial-with-gate via the live
  // engine still see the accuracy-blocked surface (no behavior change).
  // Only the explicit URL deep-link bypasses this routing.
  const isExplicitPartialDemoOverride = demoStateOverride === 'partial'
  const isAccuracyBlockedPartialSurface = Boolean(
    panelDailyReport &&
    effectiveMorningNote &&
    !isDailyReady &&
    routedDailyState === 'partial' &&
    showDailyAccuracyGate &&
    !isFullUsableDailyReport(panelDailyReport) &&
    !isExplicitPartialDemoOverride
  )
  const inferredYesterdayReport = useMemo(() => {
    if (effectiveYesterdayReport) return effectiveYesterdayReport
    if (!Array.isArray(resolvedAnalysisHistory) || resolvedAnalysisHistory.length === 0) return null

    const currentId = panelDailyReport?.id
    const currentDate = String(
      panelDailyReport?.date || panelDailyReport?.marketDate || ''
    ).replace(/-/g, '/')
    return (
      resolvedAnalysisHistory.find((report) => {
        if (!report || typeof report !== 'object') return false
        if (currentId && report.id === currentId) return false
        const reportDate = String(report.date || report.marketDate || '').replace(/-/g, '/')
        return !currentDate || !reportDate || reportDate !== currentDate
      }) || null
    )
  }, [
    panelDailyReport?.date,
    panelDailyReport?.id,
    panelDailyReport?.marketDate,
    resolvedAnalysisHistory,
    effectiveYesterdayReport,
  ])
  const panelReportTodayPnl = readReportTodayPnl(panelDailyReport)
  const usesPanelReportFloat = portfolioFloat == null && panelDailyReport != null
  const resolvedPortfolioFloat = portfolioFloat ?? panelReportTodayPnl.totalTodayPnl
  const resolvedPortfolioFloatPct =
    portfolioFloatPct ??
    (usesPanelReportFloat && panelReportTodayPnl.isUnavailable
      ? null
      : resolvePortfolioFloatPct(panelDailyReport))
  const resolvedPortfolioFloatCoverageNote = usesPanelReportFloat
    ? panelReportTodayPnl.coverageNote
    : ''
  const resolvedPortfolioFloatIsIntraday = Boolean(
    portfolioFloat != null && portfolioFloatIsIntraday
  )
  const resolvedWeeklyHitRateBreakdown =
    weeklyHitRateBreakdown && typeof weeklyHitRateBreakdown === 'object'
      ? weeklyHitRateBreakdown
      : null
  // Phase 4A-extension F3 (Codex + Qwen 10/10/10 consensus) — toggle
  // reflects `routedDailyState` (actually-rendered) not
  // `effectiveDailyState` (user-picked). Pre-F3 the user could click
  // "READY" on a t0-preliminary report: `effectiveDailyState='ready'`
  // but `stageBlockedReadyState` re-routed render to PARTIAL, leaving
  // the toggle highlighting READY while the surface showed PARTIAL.
  // The mismatch read as a broken click in the user's complaint
  // about「內容變得有點重疊」(content overlap/confusion).
  const dailyDemoStateToggle =
    dailyDemoToggleEnabled &&
    h(DailyRitualStateToggle, {
      currentState: routedDailyState,
      onSelect: setDemoStateOverride,
      enabled: dailyDemoToggleEnabled,
    })
  const handleShowDiagnosticArchiveChange = (nextValue) => {
    const normalizedNextValue = Boolean(nextValue)
    setShowDiagnosticArchive(normalizedNextValue)
    writeShowDiagnosticArchive(portfolioId, normalizedNextValue)
  }
  const handleAddTradeClick =
    typeof onAddTradeClick === 'function'
      ? onAddTradeClick
      : () => {
          if (typeof setTab === 'function') setTab('trade')
        }
  // Charter P3 batch 2 R2 (Codex R1 P2): centralize archive selection so URL
  // `?date=YYYY-MM-DD` stays in sync with React state. Without this, a user
  // clicks an archive day, the in-memory state routes them to PARTIAL/READY,
  // but refresh/share/reopen drops them back to today's WAITING surface —
  // recreating the original "也沒辦法看前一天的" complaint through a different
  // door.
  //
  // Internal state uses slash form `YYYY/MM/DD`; canonical URL form is ISO
  // hyphen `YYYY-MM-DD` (per `getInitialSelectedArchiveDate`). Preserves
  // unrelated params (`expandedStock`, etc.) via in-place mutation of the
  // existing search-string copy.
  //
  // R3 fix (Codex R2 P1.1): explicitly DELETE `dailyDemoState` from the URL.
  // Preserving it caused the R1 B.4 forced-READY bug to return through the
  // URL door — a refreshed `?dailyDemoState=ready&date=...` would force the
  // READY surface even when the selected archive's tier is SUMMARY/PARTIAL,
  // re-creating the same routing inconsistency the in-memory
  // `setDemoStateOverride(null)` was meant to prevent.
  const commitArchiveDateSelection = (date) => {
    const normalized = String(date || '')
      .trim()
      .replace(/-/g, '/')
    if (!normalized) return
    setSelectedArchiveDate(normalized)
    setPdfExportStatus('idle')
    setPdfExportReason(null)
    setPdfBlockedEntry(null)
    // R4 fix (Qwen R3 F1): also clear the IN-MEMORY `demoStateOverride`. R3a
    // cleared the URL `dailyDemoState`, but `demoStateOverride` was already
    // hydrated to React state on mount via `getInitialDailyDemoState`. The 3
    // `DailyArchiveTimeline.onSelect` call sites pass this function directly
    // (no wrapper), so without clearing here the R1 B.4 forced-READY bug
    // returns through the in-memory door even though the URL door is closed.
    setDemoStateOverride(null)
    if (typeof window === 'undefined' || !window.history?.replaceState) return
    try {
      const url = new URL(window.location.href)
      url.searchParams.set('date', normalized.replace(/\//g, '-'))
      url.searchParams.delete('dailyDemoState')
      window.history.replaceState(window.history.state, '', url.toString())
    } catch {
      // URL constructor / replaceState failure is non-fatal — state is set.
    }
  }
  const handleViewYesterday = () => {
    if (!inferredYesterdayReport) return
    if (typeof onViewYesterday === 'function') {
      onViewYesterday(inferredYesterdayReport)
      return
    }
    const date = String(inferredYesterdayReport.date || inferredYesterdayReport.marketDate || '')
      .trim()
      .replace(/-/g, '/')
    if (date) commitArchiveDateSelection(date)
    // Charter P3 batch 2 R2 fix (Codex R1 B.4): do NOT force READY override.
    // PR #215 widened SUMMARY/DATA_ONLY archives — forcing READY here makes a
    // SUMMARY archive miss both isDailyReady and isDailyPartial branches and
    // fall through to legacy rendering. Clear any prior override and let the
    // composer route based on the selected report's tier.
    setDemoStateOverride(null)
  }
  // Charter P3 batch 2 fix #2 (2026-05-24): handler for the new WAITING archive
  // recovery block. Same shape as DailyArchiveTimeline.onSelect, but
  // additionally clears demoStateOverride so the user exits the WAITING
  // surface naturally (composer derives FULL/PARTIAL/WAITING from the selected
  // archive's tier — no forced surface).
  const handleSelectWaitingArchiveDate = (date) => {
    commitArchiveDateSelection(date)
    setDemoStateOverride(null)
  }
  const handleReviewHoldings = () => {
    if (typeof setTab === 'function') setTab('holdings')
  }
  const handleDelayAnalysis = () => {
    if (typeof onDelayAnalysis === 'function') {
      onDelayAnalysis()
      return
    }
    handleReviewHoldings()
  }
  const handleExportPdf = (ev) => {
    ev?.stopPropagation?.()
    if (!canExportDailyPdf) return
    if (benchmarkPending) return
    setPdfExportReason(null)
    setPdfBlockedEntry(null)
    if (rawExportResolution.notFound || !rawExportDailyReport) {
      setPdfExportStatus('error')
      setPdfExportReason('source-report-not-found')
      return
    }
    const reportForPdf = rawExportDailyReport
    const rawPid = String(portfolioId || 'me').trim() || 'me'
    const safePid = /^[a-zA-Z0-9_-]{1,64}$/.test(rawPid) ? rawPid : 'me'
    const isoDate = /^\d{4}\/\d{2}\/\d{2}$/.test(exportSurfaceDateKey)
      ? exportSurfaceDateKey.replace(/\//g, '-')
      : ''
    const baseReturnUrl = `/portfolio/${encodeURIComponent(safePid)}/daily`
    const currentReturnUrl = isoDate ? `${baseReturnUrl}?date=${isoDate}` : baseReturnUrl
    const exportCtx = {
      dailyReport: reportForPdf,
      renderContext: exportSurfaceResult.renderContext,
      isPastArchiveExport,
      portfolioName,
      portfolioId,
      returnUrl: currentReturnUrl,
      totalVal,
      holdings,
      viewMode,
      holdingsPriceIndex: exportSurfaceResult.renderContext?.holdingsPriceIndex,
      analysisHistory: resolvedAnalysisHistory,
    }
    if (
      !isPrintableDailyReport(reportForPdf, {
        isPastArchiveExport: Boolean(isPastArchiveExport),
      })
    ) {
      setPdfExportStatus('error')
      setPdfExportReason('not-printable')
      return
    }
    let normalized = null
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- surface unexpected payload normalization failure cleanly
    try {
      normalized = normalizeDailyPrintPayload(exportCtx)
    } catch (err) {
      console.warn('[pdf-export] normalize failed', err)
      setPdfExportStatus('error')
      setPdfExportReason('write-failed')
      return
    }
    const { id, reason } = writeDailyPrintPayload(exportCtx, undefined, normalized)
    if (!id) {
      setPdfExportStatus('error')
      setPdfExportReason(reason)
      return
    }
    const coverParam = normalizePdfCoverVariant(pdfCoverVariant).toLowerCase()
    const printUrl = `/daily-report-print.html?payloadKey=${encodeURIComponent(id)}&cover=${coverParam}`
    const opened = window.open(printUrl, '_blank')
    if (!opened) {
      setPdfExportStatus('error')
      setPdfExportReason('popup-blocked')
      setPdfBlockedEntry({ url: printUrl, scopeKey: pdfExportScopeKey })
      return
    }
    setPdfExportStatus('idle')
    setPdfExportReason(null)
    setPdfBlockedEntry(null)
  }
  const handlePreviewReport =
    typeof onPreviewReport === 'function' ? onPreviewReport : handleExportPdf

  useEffect(() => {
    let active = true
    // Phase 6.5 R3 fix #1 (Charter P2 triangulated P1 · user 2026-05-23):
    // When the URL explicitly requests `?dailyDemoState=partial`, the user is
    // intentionally pinning the PARTIAL surface (design QA, dogfood, deep-
    // link verification). Auto-confirm-on-mount would silently auto-promote
    // a t0-preliminary report to t1, replacing the partial UI with the ready
    // UI before the user can inspect it. Pre-R3 only canonical-capture mode
    // was protected (`isCanonicalCaptureMode && effectiveDailyState ===
    // 'partial'`), so visual baselines passed while production deep-links
    // still collapsed. Extending the guard to honor an explicit
    // `demoStateOverride === 'partial'` preserves the surface for any
    // partial deep-link, not just canonical capture.
    const isExplicitPartialOverride = demoStateOverride === 'partial'
    if (
      (isCanonicalCaptureMode && effectiveDailyState === 'partial') ||
      isExplicitPartialOverride ||
      !dailyReport ||
      isFixedFormatDailyReport(dailyReport) ||
      dailyReport.analysisStage !== 't0-preliminary' ||
      typeof maybeAutoConfirmDailyReport !== 'function'
    ) {
      return () => {
        active = false
      }
    }

    Promise.resolve()
      .then(() => {
        if (active) setAutoConfirmState({ status: 'checking' })
        return maybeAutoConfirmDailyReport(dailyReport)
      })
      .then((result) => {
        if (!active) return
        if (!result || result.status === 'triggered' || result.status === 'skipped') {
          setAutoConfirmState(null)
          return
        }
        setAutoConfirmState(result)
      })
      .catch(() => {
        if (active) setAutoConfirmState({ status: 'error' })
      })

    return () => {
      active = false
    }
  }, [
    dailyReport,
    demoStateOverride,
    effectiveDailyState,
    isCanonicalCaptureMode,
    maybeAutoConfirmDailyReport,
  ])

  const navigateToNeedsReview = () => {
    if (typeof setTab === 'function') setTab('news')
    const firstId = liveNeedsReview[0]?.id
    if (firstId && typeof setExpandedNews === 'function') {
      setExpandedNews(new Set([firstId]))
    }
  }

  const effectiveCanRunAnalysis = manualAnalysisEnabled !== false && canRunAnalysis !== false

  const handleRunDailyAnalysis =
    typeof runDailyAnalysis === 'function'
      ? async (...args) => {
          setManualAiNotice('')
          // eslint-disable-next-line codebase-rules/no-component-trycatch -- surface missing AI key clearly without crashing the panel
          try {
            const result = await runDailyAnalysis(...args)
            if (
              result?.reason === AI_NOT_CONFIGURED_CODE ||
              isAiNotConfiguredError(result?.error)
            ) {
              setManualAiNotice(AI_NOT_CONFIGURED_MESSAGE)
            }
            return result
          } catch (error) {
            if (isAiNotConfiguredError(error)) {
              setManualAiNotice(AI_NOT_CONFIGURED_MESSAGE)
              return { ok: false, reason: AI_NOT_CONFIGURED_CODE }
            }
            throw error
          }
        }
      : undefined

  const retryDailyAccuracyGate = () => {
    if (isPreliminaryReport && typeof maybeAutoConfirmDailyReport === 'function' && dailyReport) {
      Promise.resolve(maybeAutoConfirmDailyReport(dailyReport))
        .then((result) => {
          if (!result || result.status === 'triggered' || result.status === 'skipped') {
            setAutoConfirmState(null)
            return
          }
          setAutoConfirmState(result)
        })
        .catch(() => {
          setAutoConfirmState({ status: 'error' })
        })
      return
    }

    if (effectiveCanRunAnalysis && typeof runDailyAnalysis === 'function') runDailyAnalysis()
  }

  const handleGoResearch = () => {
    if (!isReadableAuthSessionAvailable()) {
      setResearchAuthWarning('需要登入後才能用')
      return
    }
    setResearchAuthWarning('')
    if (typeof setTab === 'function') setTab('research')
  }

  const dailyReportSurface = h(DailyReportStateRouter, {
    variant: 'auto',
    state: {
      routedDailyState,
      isDailyWaiting,
      isDailyPartial,
      isDailyReady,
      isAccuracyBlockedPartialSurface,
      isInsiderCompressed,
      isCanonicalCaptureMode,
      isPreliminaryReport,
      analyzing,
      analyzeStep,
      manualAiNotice,
      hasPendingReview,
      viewMode,
      morningNote: effectiveMorningNote,
      dailyExpanded,
      autoConfirmState,
      demoStateOverride,
      selectedRitualDate,
      showDiagnosticArchive,
      diagnosticArchiveCount,
      researchAuthWarning,
      staleStatus: dailyPanelStaleStatus,
      focusedStockCode: expandedStock,
      lastClosedTradingDay,
      historyLoadFailed: analysisHistoryStatus?.status === 'error',
      newestOutdatedDay: resolveOutdatedReportDay(panelDailyReport, lastClosedTradingDay),
      reportDay: resolveOutdatedReportDay(visibleRitualReport, lastClosedTradingDay),
    },
    reports: {
      stateSurfaceReport,
      dataSectionReport,
      visibleRitualReport,
      dailyAnalysisErrorReport,
      panelDailyReport,
      inferredYesterdayReport,
      analysisHistory: resolvedAnalysisHistory,
    },
    ritual: {
      archive: dailyRitual.archive,
      hero: dailyRitual.hero,
      copyText: dailyRitual.copyText,
      pillars: dailyRitual.pillars,
      holdingActions: dailyRitual.holdingActions,
      hitRows: dailyRitual.hitRows,
      hitHistory,
      canShowActions: dailyRitual.canShowActions,
      canShowArchive: dailyRitual.canShowArchive,
      canShowDataSections: dailyRitual.canShowDataSections,
      canShowHitRate: dailyRitual.canShowHitRate,
      isStreaming: dailyRitual.isStreaming,
      report: dailyRitual.report,
    },
    holdings: {
      holdings,
      watchlist,
      tradeLog,
      weeklyHitRate,
      weeklyHitRateBreakdown: resolvedWeeklyHitRateBreakdown,
      weeklyAccountability,
      marketSnapshot,
      previewEvents,
      portfolioFloat: resolvedPortfolioFloat,
      portfolioFloatPct: resolvedPortfolioFloatPct,
      portfolioFloatCoverageNote: resolvedPortfolioFloatCoverageNote,
      portfolioFloatIsIntraday: resolvedPortfolioFloatIsIntraday,
      countdownToOpenMs,
    },
    cards: {
      complianceNote,
      sourceCompleteness,
      datasetStatus,
      dataSectionCrossPortfolioEvents,
      liveNeedsReview,
      dailyDemoStateToggle,
      newsEvents,
    },
    accuracy: {
      dailyAccuracyGate,
      dailyAccuracyGateKey,
      showDailyAccuracyGate,
      onRetryDailyAccuracyGate: retryDailyAccuracyGate,
      onDismissDailyAccuracyGate: (key = dailyAccuracyGateKey) => setDismissedAccuracyGateKey(key),
    },
    pdf: {
      canExportDailyPdf,
      // 2026-06-03 W2: forward stable export block reason so the 3
      // button render sites (DailyReadyState / DailyReportEvidenceSections /
      // DailyReportStateRouter hidden slot) can show the right
      // disabled-state copy without duplicating gate logic.
      exportBlockReason: surfaceExportBlockReason,
      pdfExportStatus: effectivePdfExportStatus,
      pdfExportReason: effectivePdfExportReason,
      pdfBlockedUrl: effectivePdfBlockedUrl,
      coverVariant: pdfCoverVariant,
      onCoverVariantChange: (nextVariant) =>
        setPdfCoverVariant(normalizePdfCoverVariant(nextVariant)),
      benchmarkPending,
      printGateBenchmarkStatus,
      onExportPdf: handleExportPdf,
    },
    actions: {
      onAddTradeClick: handleAddTradeClick,
      onViewYesterday: handleViewYesterday,
      onSelectWaitingArchiveDate: handleSelectWaitingArchiveDate,
      onReviewHoldings: handleReviewHoldings,
      onDelayAnalysis: handleDelayAnalysis,
      onRunAnalysis: handleRunDailyAnalysis,
      onPreviewReport: handlePreviewReport,
      onNavigateNeedsReview: navigateToNeedsReview,
      onFeedback: handleFeedback,
      onResearch: handleGoResearch,
      onToggleDailyExpanded: () => setDailyExpanded((prev) => !prev),
      onNavigate: setTab,
      onNavigateExpand: (id) => setExpandedNews(new Set([id])),
      onSelectArchiveDate: commitArchiveDateSelection,
      onShowDiagnosticArchiveChange: handleShowDiagnosticArchiveChange,
    },
    manualAnalysisEnabled,
    canRunAnalysis: effectiveCanRunAnalysis,
  })

  return h(
    Fragment,
    null,
    h(
      'div',
      {
        'data-testid': 'daily-live-region',
        'aria-live': 'polite',
        'aria-atomic': 'true',
        style: DAILY_LIVE_REGION_STYLE,
      },
      liveMessage
    ),
    dailyReportSurface
  )
}
