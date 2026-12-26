// @ts-check
// @arch-page: docs/architecture/pages.md#1-dailypage--daily
// @arch-decisions: 2026-05-29-state-component-isolation · 2026-05-29-row-kind-required · 2026-05-13-daily-analysis-state-contract · 2026-05-14-daily-pdf-error-reasons
// HIGH-RISK SURFACE: state-component-isolation forbids cross-mount; rowKind 過濾 must enforce acceptedRowKinds=['ai'] in READY; PDF export must full-only per state contract §9.
import { useMemo } from 'react'
import { AccuracyGateBlock, AsOfLabel, formatAsOfMonthDay } from '../common'
import DailyRitualSectionTitle from './DailyRitualSectionTitle.jsx'
import DailyRitualStep from './DailyRitualStep.jsx'
import StockBreakdownSection from './StockBreakdownSection.jsx'
import { readCanonicalCaptureModeFromWindow } from '../../hooks/useAppShellUiState.js'
import { resolvePdfExportErrorMessage } from '../../lib/dailyPrintPayload.js'
import { buildInlineConfirmationStatus } from '../../lib/dailyConfirmationStatus.js'
import {
  countAcceptedStockSignalRows,
  isFullUsableDailyReport,
} from '../../lib/dailyReportContract.js'
import { formatSignedPct } from '../../lib/dailyReportHelpers.js'
// Phase 4A · shared copy + helpers. Phase 4A R2 reversed direction —
// pre-R1 READY's local kicker said `每日儀式` (zh) while WAITING/PARTIAL
// said `每日 ritual` (zh + en). Codex+Qwen R1 共識 flipped the
// foundation to all-zh `每日儀式` (locale-coherent brand voice).
import { READY_FALLBACKS, RITUAL_KICKER } from '../../lib/dailyRitualCopy.js'
import {
  buildRitualStatusStamp,
  normalizeRitualText,
  parseConfidencePct,
} from '../../lib/dailyRitualHelpers.js'
import { toNullableNumber } from '../../lib/numericUtils.js'

const READY_KICKER = RITUAL_KICKER
const NARRATIVE_FALLBACK = READY_FALLBACKS.narrative
const CONCLUSION_HEADLINE_FALLBACK = READY_FALLBACKS.conclusionHeadline
const CONCLUSION_PULLQUOTE_FALLBACK = READY_FALLBACKS.conclusionPullquote
const DAILY_REPORT_PRINT_PATH = '/daily-report-print.html'
const READY_ACCEPTED_ROW_KINDS = Object.freeze(['ai'])
const INLINE_CONFIRMATION_STATUS_STYLE = Object.freeze({
  marginLeft: 8,
  color: 'rgba(250, 250, 250, 0.78)',
  letterSpacing: 0,
  textTransform: 'none',
  lineHeight: 1.6,
})

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, any>} */ (value)
    : {}
}

// Phase 4A · use shared helpers (Codex+Qwen consensus). READY-specific
// `%` parsing moves to `parseConfidencePct` (domain-aware) per Qwen
// 反駁: don't merge `%` semantics into general numeric utility.
const normalizeText = normalizeRitualText

export function openDailyReportPrintPage() {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return
  window.open(DAILY_REPORT_PRINT_PATH, '_blank')
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function stripMarkdown(value) {
  return normalizeText(value)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed || /^```/.test(trimmed) || /^#{1,6}\s+/.test(trimmed)) return ''
      return trimmed
        .replace(/^>\s?/, '')
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/\*(?!\s)([^*]+?)(?<!\s)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
    })
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function firstParagraph(value, fallback = NARRATIVE_FALLBACK) {
  const raw = normalizeText(value)
  if (!raw) return fallback
  const paragraph = raw
    .split(/\n\s*\n/)
    .map(stripMarkdown)
    .find(Boolean)
  return paragraph || fallback
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDuration(value) {
  const number = parseConfidencePct(value)
  if (number == null) return ''
  if (number > 100) return `${(number / 1000).toFixed(1)}s`
  return `${number.toFixed(number % 1 === 0 ? 0 : 1)}s`
}

function toTraceNumber(value) {
  return toNullableNumber(value)
}

function formatTraceMs(value) {
  const number = toTraceNumber(value)
  if (number == null) return '—'
  return number >= 1000 ? `${(number / 1000).toFixed(1)}s` : `${Math.round(number)}ms`
}

function resolveBlindTraceLabel(aiBlind) {
  return aiBlind?.skipped ? '盲測 — manual 略過' : '盲測 AI'
}

function resolveFallbackBrainStatusLabel(status) {
  const normalizedStatus = String(status || '').trim()
  if (normalizedStatus === 'success') return '✓ 已更新'
  if (normalizedStatus === 'failed') return '✗ 失敗'
  if (normalizedStatus === 'running') return '• 當時處理中'
  if (normalizedStatus === 'queued') return '• 當時排隊中'
  if (normalizedStatus === 'skipped') return '— 主分析已含'
  return ''
}

function resolveAnalysisTrace(report, analysisTrace) {
  if (analysisTrace && typeof analysisTrace === 'object') return analysisTrace
  return report?.analysisTrace && typeof report.analysisTrace === 'object'
    ? report.analysisTrace
    : null
}

function buildTraceRows(analysisTrace) {
  const steps = asRecord(analysisTrace?.steps)
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const finmindRequested = Number(steps.finmindHydration?.requestedCodes) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const finmindMissing = Number(steps.finmindHydration?.missingCodes) || 0
  const finmindReady = Math.max(0, finmindRequested - finmindMissing)
  const aiBlindRowValue = steps.aiBlind?.skipped ? '—' : formatTraceMs(steps.aiBlind?.ms)
  const fallbackBrainStatusLabel = resolveFallbackBrainStatusLabel(steps.aiFallbackBrain?.status)
  const fallbackRowValue = fallbackBrainStatusLabel || formatTraceMs(steps.aiFallbackBrain?.ms)
  return [
    ['報價同步', steps.quoteSync?.ms],
    ['大盤指數', steps.indexFetch?.ms],
    [`FinMind ${finmindReady}/${finmindRequested}`, steps.finmindHydration?.ms],
    [resolveBlindTraceLabel(steps.aiBlind), aiBlindRowValue],
    [
      `主分析 AI${steps.aiMain?.firstDeltaMs ? ` · 首字 ${formatTraceMs(steps.aiMain.firstDeltaMs)}` : ''}`,
      steps.aiMain?.ms,
    ],
    [
      `STOCK_SIGNALS${steps.aiSignalsRepair?.triggered ? ` · ${steps.aiSignalsRepair.batches?.length || 0} 批` : ''}`,
      steps.aiSignalsRepair?.totalMs,
    ],
    ['策略大腦 fallback', fallbackRowValue],
    [`本機保存 · ${steps.persistence?.observationCount ?? 0} 筆觀察`, steps.persistence?.ms],
  ].filter(([, ms]) => ms != null)
}

function AnalysisTraceDiagnostics({ analysisTrace }) {
  if (!analysisTrace) return null
  const rows = buildTraceRows(analysisTrace)
  return (
    <details
      className="daily-analysis-diagnostics"
      data-testid="daily-analysis-diagnostics"
      style={{
        margin: '24px 0 0',
        padding: '14px 16px',
        border: '1px solid rgba(11, 18, 14, 0.12)',
        background: 'var(--bone-soft, #fafafa)',
      }}
    >
      <summary className="caps" style={{ cursor: 'pointer' }}>
        {`分析計時診斷 · ${formatTraceMs(analysisTrace.totalMs)}`}
      </summary>
      <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
        {rows.map(([label, value]) => (
          <div
            key={label}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 16,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
            }}
          >
            <span>{label}</span>
            <span className="num">{value}</span>
          </div>
        ))}
      </div>
    </details>
  )
}

/**
 * @param {Record<string, any>} report
 * @returns {string}
 */
function formatDoneStepSub(report) {
  const duration = formatDuration(
    report.analysisDurationMs ||
      report.buildDurationMs ||
      report.generationMs ||
      report.elapsedMs ||
      report.durationMs ||
      report.durationSeconds
  )
  return [normalizeText(report.time), duration].filter(Boolean).join('·') || '已產出'
}

/**
 * @param {Record<string, any>} report
 * @returns {number | null}
 */
function resolveConfidence(report) {
  if (!isFullUsableDailyReport(report)) return null
  const candidates = [
    report.confidencePct,
    report.confidence,
    report.aiConfidence,
    report.aggregateStats?.confidencePct,
    report.aggregateStats?.confidence,
  ]
  const number = candidates.map(parseConfidencePct).find((item) => item != null)
  // Audit Phase 2C E1 (Codex enumeration) — fall through to `null`
  // when no real confidence source is present. Previously this minted
  // a hardcoded `88` for every FULL-tier report missing
  // `confidencePct`/`confidence`/`aiConfidence`/`aggregateStats.*`,
  // so the highest-trust surface fabricated confidence with no model
  // backing. Callers already render the chip only when this returns
  // a non-null number (line 549 `confidence == null ? null : ...`).
  if (number == null) return null
  return Math.max(0, Math.min(100, Math.round(number <= 1 ? number * 100 : number)))
}

/**
 * @param {Record<string, any>} report
 * @returns {string}
 */
function resolveHeroNarrative(report) {
  return (
    normalizeText(report.signalSummary) ||
    firstParagraph(report.aiInsight || report.insight || report.summary, NARRATIVE_FALLBACK)
  )
}

/**
 * @param {Record<string, any>} report
 * @param {string} narrative
 * @returns {string}
 */
function resolveHeroCopy(report, narrative) {
  const copy = firstParagraph(report.heroCopy || report.aiInsight || report.insight || '', '')
  return copy && copy !== narrative ? copy : ''
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeHeadlineText(value) {
  return normalizeText(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<span[^>]*>/gi, '')
    .replace(/<\/span>/gi, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\s*\n\s*/g, '\n')
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function extractMarkedAccent(value) {
  const raw = normalizeText(value)
  const match = raw.match(/<span[^>]*(?:var\(--cta\)|cta|orange|#ec662d)[^>]*>([\s\S]*?)<\/span>/i)
  return match ? stripMarkdown(match[1]) : ''
}

/**
 * @param {Record<string, any>} report
 * @returns {{ headline: string, accent: string }}
 */
function resolveConclusionHeadline(report) {
  const rawHeadline =
    normalizeText(report.conclusionHeadline) ||
    firstParagraph(report.aiInsight || report.insight, CONCLUSION_HEADLINE_FALLBACK)
  const headline = normalizeHeadlineText(rawHeadline) || CONCLUSION_HEADLINE_FALLBACK
  const accent = normalizeText(report.conclusionAccent) || extractMarkedAccent(rawHeadline)
  return { headline, accent: headline.includes(accent) ? accent : '' }
}

/**
 * @param {string} text
 * @param {string} accent
 * @returns {import('react').ReactNode}
 */
function renderHeadlineWithAccent(text, accent) {
  const lines = text.split('\n')
  return lines.map((line, lineIndex) => {
    const parts = accent ? line.split(accent) : [line]
    return (
      <span key={`${line}-${lineIndex}`} className="daily-ready-conclusion-line">
        {parts.map((part, partIndex) => (
          <span key={`${part}-${partIndex}`}>
            {part}
            {accent && partIndex < parts.length - 1 ? (
              <span className="daily-ready-conclusion-accent">{accent}</span>
            ) : null}
          </span>
        ))}
        {lineIndex < lines.length - 1 ? <br /> : null}
      </span>
    )
  })
}

/**
 * @param {Record<string, any>} report
 * @returns {string}
 */
function resolveConclusionPullquote(report) {
  return (
    normalizeText(
      report.conclusionPullquote ||
        report.pullquote ||
        report.aggregateStats?.netEffectText ||
        report.aggregateStats?.summary
    ) || CONCLUSION_PULLQUOTE_FALLBACK
  )
}

/**
 * @param {Record<string, any>} dailyReport
 * @returns {Map<string, Record<string, any>>}
 */
function buildChangeMap(dailyReport) {
  const map = new Map()
  const changes = Array.isArray(dailyReport.changes) ? dailyReport.changes : []
  changes.forEach((item) => {
    const change = asRecord(item)
    const code = normalizeText(change.code || change.stockCode || change.symbol || change.ticker)
    if (code) map.set(code, change)
  })
  return map
}

/**
 * @param {Record<string, any>} holding
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveHoldingCode(holding, change) {
  return normalizeText(
    holding.code ||
      holding.stockCode ||
      holding.symbol ||
      holding.ticker ||
      change.code ||
      change.stockCode
  )
}

/**
 * @param {Record<string, any>} holding
 * @param {Record<string, any>} change
 * @returns {number | null}
 */
function resolveHoldingPct(holding, change) {
  return parseConfidencePct(
    holding.todayPct ??
      holding.today_pct ??
      holding.changePct ??
      holding.change_pct ??
      holding.dailyChangePct ??
      holding.dayChangePct ??
      change.todayPct ??
      change.today_pct ??
      change.changePct ??
      change.change_pct
  )
}

/**
 * @param {Array<unknown>} holdings
 * @param {unknown} dailyReport
 * @returns {Array<{ id: string, code: string, name: string, pct: number }>}
 */
function resolvePerfRows(holdings, dailyReport) {
  const report = asRecord(dailyReport)
  const changeMap = buildChangeMap(report)
  const explicitRows = Array.isArray(report.perfRows)
    ? report.perfRows
    : Array.isArray(report.stockBreakdownRows)
      ? report.stockBreakdownRows
      : null
  const safeHoldings = explicitRows || (Array.isArray(holdings) ? holdings : [])

  const rows = safeHoldings
    .map((item, index) => {
      const holding = asRecord(item)
      const provisionalCode = normalizeText(
        holding.code || holding.stockCode || holding.symbol || holding.ticker
      )
      const change = provisionalCode ? asRecord(changeMap.get(provisionalCode)) : {}
      const code = resolveHoldingCode(holding, change)
      const pct = resolveHoldingPct(holding, change)
      if (!code || pct == null) return null
      return {
        id: normalizeText(holding.id || change.id) || `${code}-${index}`,
        code,
        name: normalizeText(holding.name || holding.stockName || change.name || change.stockName),
        pct,
      }
    })
    .filter(Boolean)

  if (explicitRows) return rows.slice(0, 5)

  return rows.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 5)
}

/**
 * @param {{
 *   holdings?: Array<unknown>,
 *   dailyReport?: Record<string, any> | null,
 * }} props
 */
export function HoldingsPerfBars({ holdings = [], dailyReport = null }) {
  const rows = useMemo(() => resolvePerfRows(holdings, dailyReport), [holdings, dailyReport])
  const maxAbs = Math.max(0, ...rows.map((row) => Math.abs(row.pct)))

  return (
    <aside className="holdings-perf" data-testid="holdings-perf-bars">
      <div className="caps holdings-perf-kicker">持倉今日表現</div>
      {rows.length === 0 ? (
        <div className="holdings-perf-empty" data-testid="holdings-perf-empty">
          沒有可顯示的持倉表現
        </div>
      ) : (
        <div className="holdings-perf-list">
          {rows.map((row) => {
            const positive = row.pct >= 0
            const width = maxAbs > 0 ? (Math.abs(row.pct) / maxAbs) * 100 : 0
            return (
              <div
                key={row.id}
                className="holdings-perf-row"
                data-testid="holdings-perf-row"
                data-tone={positive ? 'cta' : 'textSec'}
              >
                <span className="holdings-perf-stock">
                  <span className="num holdings-perf-code">{row.code}</span>
                  {row.name ? <span className="holdings-perf-name">{row.name}</span> : null}
                </span>
                <span className="holdings-perf-track" aria-hidden="true">
                  <span
                    className={`holdings-perf-fill ${positive ? 'is-positive' : 'is-negative'}`}
                    style={{ '--holdings-perf-width': `${width}%` }}
                  />
                </span>
                <span className="num holdings-perf-pct">{formatSignedPct(row.pct)}</span>
              </div>
            )
          })}
        </div>
      )}
    </aside>
  )
}

/**
 * @param {{
 *   dailyReport?: Record<string, any> | null,
 *   holdings?: Array<unknown>,
 *   analysisHistory?: Array<unknown>,
 *   viewMode?: string,
 *   reportDay?: string | null,
 *   analyzing?: boolean,
 *   analyzeStep?: string,
 *   historyAction?: any,
 *   onPreviewReport?: () => void,
 *   onExportPdf?: () => void,
 *   canExportPdf?: boolean | null,
 *   exportBlockReason?: string | null,
 *   pdfExportStatus?: string,
 *   pdfExportReason?: string | null,
 *   pdfBlockedUrl?: string | null,
 *   coverVariant?: string,
 *   onCoverVariantChange?: (variant: string) => void,
 *   printGateBenchmarkStatus?: string,
 *   benchmarkPending?: boolean,
 *   accuracyGate?: any,
 *   showAccuracyGate?: boolean,
 *   onRetryGate?: () => void,
 *   onDismissGate?: () => void,
 *   stateToggle?: import('react').ReactNode,
 *   analysisTrace?: Record<string, any> | null,
 * }} props
 */
export function DailyReadyState({
  dailyReport = null,
  // M/D of a report older than the last trading day; null for the current one.
  reportDay = null,
  holdings = [],
  analysisHistory = [],
  viewMode = 'retail',
  analyzing = false,
  analyzeStep = '',
  historyAction = null,
  onPreviewReport,
  onExportPdf,
  canExportPdf = null,
  exportBlockReason = null,
  pdfExportStatus = 'idle',
  pdfExportReason = null,
  pdfBlockedUrl = null,
  coverVariant = 'C',
  onCoverVariantChange,
  printGateBenchmarkStatus = 'idle',
  benchmarkPending = false,
  accuracyGate = null,
  showAccuracyGate = true,
  onRetryGate = undefined,
  onDismissGate = undefined,
  stateToggle = null,
  focusedStockCode = null,
  analysisTrace = null,
}) {
  const report = asRecord(dailyReport)
  const resolvedAnalysisTrace = resolveAnalysisTrace(report, analysisTrace)
  const acceptedAiRowCount = countAcceptedStockSignalRows(report, READY_ACCEPTED_ROW_KINDS)
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const confidence = resolveConfidence(report)
  const confidenceLabel = confidence == null ? '' : `信心 ${confidence}%`
  const statusStamp = buildRitualStatusStamp('ready', normalizeText(report.time))
  const reportAsOfDate = report.marketDate || report.date || report.displayDate
  const resolvedAsOfDate = formatAsOfMonthDay(reportAsOfDate) ? reportAsOfDate : null
  const reportIsFallback = Boolean(
    report.marketDateIsFallback === true ||
    report.isFallback === true ||
    report.freshness?.isFallback === true
  )
  const reportFallbackLag = toTraceNumber(
    report.marketDateFallbackLag ?? report.fallbackLag ?? report.freshness?.fallbackLag
  )
  const accuracyGateFailed = Boolean(accuracyGate)
  const inlineStatusText = buildInlineConfirmationStatus(report, {
    canExportPdf,
    exportBlockReason,
  })
  const narrative = resolveHeroNarrative(report)
  const heroCopy = resolveHeroCopy(report, narrative)
  const conclusionHeadline = resolveConclusionHeadline(report)
  const pullquote = resolveConclusionPullquote(report)
  const actionDisabled = Boolean(analyzing)
  // Audit Phase 2A R3 (Codex R2 P2) — when the parent's trust gate
  // blocks export (`canExportPdf === false`), the button must reflect
  // that visually. Previously the click handler silently no-op'd while
  // the button stayed enabled — the worst UX: hidden gate after
  // dismiss + enabled-looking action + no feedback on click.
  const exportBlockedByParent = canExportPdf === false
  const normalizedCoverVariant =
    String(coverVariant || '')
      .trim()
      .toUpperCase() === 'D'
      ? 'D'
      : 'C'
  const exportDisabled =
    actionDisabled ||
    report.analysisStage !== 't1-confirmed' ||
    exportBlockedByParent ||
    pdfExportStatus === 'writing' ||
    benchmarkPending
  // 2026-06-03 W2: when the parent surface selector blocks export for a
  // cross-date archive PDF (`exportBlockReason === 'archive-context-not-synced'`),
  // prefer that explicit copy over the generic accuracy-gate message so
  // the user understands the actual reason. See
  // docs/decisions/2026-06-03-daily-surface-selector.md §4.
  const isArchiveContextBlock = exportBlockReason === 'archive-context-not-synced'
  const exportTitle = isArchiveContextBlock
    ? '歷史持倉快照尚未同步，暫不輸出 PDF'
    : report.analysisStage !== 't1-confirmed'
      ? '最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容'
      : exportBlockedByParent
        ? '準確性閘門未通過，暫不輸出 PDF'
        : benchmarkPending
          ? '正在載入大盤比較資料…'
          : `輸出 ${normalizedCoverVariant} 版封面 PDF`
  const exportLabel = isArchiveContextBlock
    ? '歷史持倉未同步'
    : report.analysisStage !== 't1-confirmed'
      ? '輸出今日 PDF（限資料確認版）'
      : exportBlockedByParent
        ? '準確性閘門未通過'
        : benchmarkPending
          ? '大盤比較載入中…'
          : pdfExportStatus === 'writing'
            ? '輸出中…'
            : reportDay
              ? `輸出 ${reportDay} PDF →`
              : '輸出今日 PDF →'

  return (
    <section
      className="daily-ready-state"
      data-testid="daily-ready-state"
      data-view-mode={viewMode}
      data-history-count={Array.isArray(analysisHistory) ? analysisHistory.length : 0}
      aria-labelledby="daily-ready-title"
    >
      <DailyRitualSectionTitle
        id="daily-ready-title"
        kicker={READY_KICKER}
        title="盤後兩步驟。"
        lead="不是即時資訊流，是每天一次的儀式。完成它，明天才看得清。"
      />

      {stateToggle}

      <div
        className="daily-ritual-step-grid daily-ready-step-grid"
        data-testid="daily-ready-step-grid"
      >
        {[
          ['1', 'done', '日報已產出', formatDoneStepSub(report)],
          isCanonicalCaptureMode
            ? ['2', 'active', '分析中…', 'AI 拆解 + 異常檢測']
            : [
                '2',
                analyzing ? 'active' : 'done',
                analyzing ? '分析中…' : 'AI 拆解完成',
                analyzing ? normalizeText(analyzeStep) || 'AI 拆解...' : 'AI 拆解完成',
              ],
        ].map(([n, state, title, sub]) => (
          <DailyRitualStep
            key={n}
            n={n}
            state={/** @type {'todo' | 'active' | 'done'} */ (state)}
            title={title}
            sub={sub}
          />
        ))}
      </div>

      <div
        className="daily-ready-hero-grid"
        data-testid="daily-ready-hero-grid"
        style={{
          '--daily-ready-hero-columns': 'minmax(0, 1.15fr) minmax(0, 1fr)',
        }}
      >
        <div
          className="daily-ready-hero"
          data-testid="daily-ritual-hero"
          style={{ background: 'var(--ink)', color: 'var(--bone-soft)' }}
        >
          <div className="daily-ready-status-row">
            <span className="daily-ready-status-dot" aria-hidden="true" />
            <span
              key={`daily-ready-inline-status-${report.analysisStage || 'pending'}`}
              role="status"
              aria-live="polite"
              className="caps daily-ready-status-inline-text"
              style={INLINE_CONFIRMATION_STATUS_STYLE}
            >
              {inlineStatusText}
            </span>
            <div className="caps daily-ready-status">
              {statusStamp}
              {resolvedAsOfDate ? (
                <>
                  {' · '}
                  <AsOfLabel
                    resolvedTradingDay={resolvedAsOfDate}
                    isFallback={reportIsFallback}
                    fallbackLag={reportFallbackLag}
                  />
                </>
              ) : null}
            </div>
          </div>
          <div className="daily-ready-badge-row">
            {confidence == null ? null : (
              <span
                className="editorial-confidence-chip daily-ready-confidence"
                data-testid="daily-ready-confidence-chip"
              >
                <span className="editorial-confidence-chip__mark">
                  {accuracyGateFailed ? '!' : '✓'}
                </span>
                {`${confidenceLabel} (DD ${accuracyGateFailed ? '未通過' : '✓'})`}
              </span>
            )}
            {accuracyGateFailed ? (
              <span
                className="daily-ready-gate-badge"
                data-testid="daily-ready-accuracy-gate-badge"
              >
                準確性閘門未通過
              </span>
            ) : null}
          </div>
          <p className="serif daily-ready-hero-narrative">{narrative}</p>
          {heroCopy ? <p className="daily-ready-hero-copy">{heroCopy}</p> : null}
        </div>

        <HoldingsPerfBars holdings={holdings} dailyReport={report} />
      </div>

      <section className="daily-ready-conclusion" aria-labelledby="daily-ready-conclusion-title">
        <div className="caps daily-ready-conclusion-kicker">
          {['總體結論', `準確性閘門 ${accuracyGateFailed ? '未通過' : '✓'}`, confidenceLabel]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <h3 id="daily-ready-conclusion-title" className="serif daily-ready-conclusion-title">
          {renderHeadlineWithAccent(conclusionHeadline.headline, conclusionHeadline.accent)}
        </h3>
        <p className="daily-ready-conclusion-pullquote">{pullquote}</p>
        {showAccuracyGate && accuracyGate ? (
          <AccuracyGateBlock
            reason={accuracyGate.reason}
            resource={accuracyGate.resource}
            context={{
              ...accuracyGate.context,
              loginAvailable: false,
            }}
            onRetry={onRetryGate}
            onDismiss={onDismissGate}
          />
        ) : null}
      </section>

      {acceptedAiRowCount > 0 ? (
        <StockBreakdownSection
          holdings={holdings}
          dailyReport={report}
          reportDay={reportDay}
          viewMode={viewMode}
          focusedStockCode={focusedStockCode}
          acceptedRowKinds={READY_ACCEPTED_ROW_KINDS}
        />
      ) : (
        <div
          className="stock-breakdown-empty"
          data-testid="daily-ready-no-ai-rows"
          style={{
            marginTop: 24,
            padding: '18px 20px',
            border: '1px solid rgba(11, 18, 14, 0.08)',
            background: 'var(--bone-soft, #fafafa)',
          }}
        >
          <div className="caps">沒有可顯示的個股 AI 判定</div>
        </div>
      )}

      <AnalysisTraceDiagnostics analysisTrace={resolvedAnalysisTrace} />

      <div
        className="daily-ready-action-row"
        data-testid="daily-ready-action-row"
        aria-busy={analyzing ? 'true' : 'false'}
      >
        <div>
          <div className="caps">{reportDay ? `${reportDay} 儀式` : '今日儀式'} · 完成</div>
          <div className="serif daily-ready-action-copy">
            {reportDay ? `帶一份 ${reportDay} 的報告走。` : '帶一份今日報告走。'}
          </div>
        </div>
        <div className="daily-ready-action-buttons">
          {historyAction}
          <div className="daily-pdf-cover-control" data-testid="daily-pdf-cover-choice">
            <span className="caps daily-pdf-cover-label">封面</span>
            <div role="radiogroup" aria-label="PDF 封面樣式" className="daily-pdf-cover-options">
              {['C', 'D'].map((option) => {
                const active = normalizedCoverVariant === option
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active ? 'true' : 'false'}
                    className={`daily-pdf-cover-option${active ? ' is-active' : ''}`}
                    data-testid={`daily-pdf-cover-${option.toLowerCase()}`}
                    title={option === 'C' ? 'C 版 · 書脊' : 'D 版 · 大字'}
                    disabled={pdfExportStatus === 'writing'}
                    onClick={() => {
                      if (onCoverVariantChange) onCoverVariantChange(option)
                    }}
                  >
                    {option}
                  </button>
                )
              })}
            </div>
          </div>
          <button
            type="button"
            className="btn ghost daily-ready-preview"
            data-testid="daily-preview-report-button"
            disabled={exportDisabled}
            aria-disabled={exportDisabled ? 'true' : undefined}
            title={exportTitle}
            style={{
              cursor: exportDisabled ? 'not-allowed' : 'pointer',
              opacity: exportDisabled ? 0.55 : 1,
            }}
            onClick={() => {
              if (exportDisabled) return
              if (onPreviewReport) onPreviewReport()
              else if (onExportPdf) onExportPdf()
              else openDailyReportPrintPage()
            }}
          >
            {benchmarkPending ? '大盤比較載入中…' : '預覽報告'}
          </button>
          <button
            type="button"
            className="btn primary daily-ready-export"
            data-testid="daily-pdf-export-button"
            data-benchmark-gate={printGateBenchmarkStatus}
            data-export-block-reason={exportBlockReason || ''}
            disabled={exportDisabled}
            aria-disabled={exportDisabled ? 'true' : undefined}
            title={exportTitle}
            style={{
              cursor: exportDisabled ? 'not-allowed' : 'pointer',
              opacity: exportDisabled ? 0.55 : 1,
            }}
            onClick={() => {
              if (exportDisabled) return
              if (onExportPdf) onExportPdf()
              else openDailyReportPrintPage()
            }}
          >
            {exportLabel}
          </button>
        </div>
      </div>

      {pdfExportStatus === 'error' ? (
        <div
          className="daily-ready-export-error"
          data-testid="daily-pdf-export-error"
          role="status"
        >
          {resolvePdfExportErrorMessage(pdfExportReason)}
          {pdfExportReason === 'popup-blocked' && pdfBlockedUrl ? (
            <a
              href={pdfBlockedUrl}
              className="daily-pdf-blocked-link"
              data-testid="daily-pdf-blocked-link"
            >
              直接開啟列印頁
            </a>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

export default DailyReadyState
