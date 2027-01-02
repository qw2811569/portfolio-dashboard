// @ts-check
import { createElement as h } from 'react'
import { buildInlineConfirmationStatus } from '../../lib/dailyConfirmationStatus.js'
import { resolveDailyPartialPreviewEvents } from '../../lib/dailyPartialSurfaceData.js'
import {
  ACCOUNTABILITY_FALLBACKS,
  PARTIAL_CONCLUSION as SHARED_PARTIAL_CONCLUSION,
  RITUAL_BRAND_PULLQUOTE,
  RITUAL_KICKER,
  TEASER_PREVIEW_LABEL,
} from '../../lib/dailyRitualCopy.js'
import {
  buildRitualStatusStamp,
  formatRitualDateShort,
  normalizeRitualText,
  toNullableNumber,
} from '../../lib/dailyRitualHelpers.js'
import {
  normalizePartialAccountabilityRow,
  resolveAccountabilityHit,
  summarizeAccountability,
} from '../../lib/accountabilityRow.js'
import DailyRitualSectionTitle from './DailyRitualSectionTitle.jsx'
import DailyRitualStep from './DailyRitualStep.jsx'
import { formatSignedPct } from '../../lib/dailyReportHelpers.js'
import { roundDecimal, parseNonNegativeCount, roundForSignedDisplay } from '../../lib/numericUtils.js'

const DASH = '—'
const INLINE_CONFIRMATION_STATUS_STYLE = Object.freeze({
  marginLeft: 8,
  color: 'rgba(250, 250, 250, 0.78)',
  letterSpacing: 0,
  textTransform: 'none',
  lineHeight: 1.6,
})
// Phase 4A · pull from shared module
const PARTIAL_KICKER = RITUAL_KICKER
// Phase 4A · 修掉原 `剩下的 是你的` 半形空格 typo
const PARTIAL_CONCLUSION = SHARED_PARTIAL_CONCLUSION
const PARTIAL_PULLQUOTE = RITUAL_BRAND_PULLQUOTE
const TEASER_ONLY_LABEL = TEASER_PREVIEW_LABEL
// Audit Phase 2C E2 (Codex enumeration) — `4/28 把奇鋐判為熱風險...
// 5.4%` was a hardcoded marketing line minted on every partial-state
// render regardless of portfolio / dates / actual analysis history.
// Users saw a fake concrete miss as if it came from their AI history.
// Now we build the self-statement from real accountability rows. If
// no genuine miss exists (no row with `hit === false`), we say there is
// no citable miss here, without fabricating accountability.
const SELF_STATEMENT_FALLBACK = 'AI 不藏錯。這裡沒有可引用的誤判紀錄。'

/**
 * Build the self-statement from normalized accountability rows (see
 * `normalizeAccountabilityRow`). Reads `judgment` (original AI claim)
 * and `result` (what actually happened) — both already canonicalized
 * with their own fallbacks for missing data. Returns the fallback
 * when no row has `hit === false` (no genuine miss to cite).
 *
 * @param {Array<{date?: string, judgment?: string, result?: string, hit?: boolean | null}>} accountabilityRows
 * @returns {string}
 */
function resolveSelfStatement(accountabilityRows) {
  if (!Array.isArray(accountabilityRows) || accountabilityRows.length === 0) {
    return SELF_STATEMENT_FALLBACK
  }
  const miss = accountabilityRows.find((row) => row && row.hit === false)
  if (!miss) return SELF_STATEMENT_FALLBACK
  const datePart = normalizeText(miss.date)
  const judgment = normalizeText(miss.judgment)
  const result = normalizeText(miss.result)
  // Skip when the normalizer's `DASH`/no-data fallbacks are the only
  // values present — that means there's no real claim to cite.
  const hasUsableJudgment = judgment && judgment !== '尚無判斷文字'
  const hasUsableResult = result && result !== ACCOUNTABILITY_FALLBACKS.resultPartial
  // Audit Phase 2C R2 (Codex R1 P2) — require a usable JUDGMENT to
  // generate any accountability sentence. Pre-R2 a result-only miss
  // ("結果是<result>...") would render without citing what AI
  // originally claimed, which is still accountability fabrication
  // (the "miss" has no cited prediction). `result` alone is not enough.
  if (!hasUsableJudgment) return SELF_STATEMENT_FALLBACK
  const pieces = []
  if (datePart && datePart !== DASH) pieces.push(datePart)
  pieces.push(judgment)
  const head = `AI 不藏錯。${pieces.join(' ')}`
  return hasUsableResult ? `${head}，結果是${result} — 判定為誤判。` : `${head}，判定為誤判。`
}

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, any>} */ (value)
    : {}
}

// Phase 4A · replace local copies with shared helpers (Codex+Qwen consensus).
const normalizeText = normalizeRitualText
const formatDateShort = formatRitualDateShort

/**
 * @param {unknown} dateValue
 * @param {unknown} timeValue
 * @returns {string}
 */
function formatStatusStamp(dateValue, timeValue) {
  const stamp = [formatDateShort(dateValue), normalizeText(timeValue)].filter(Boolean).join(' ')
  return buildRitualStatusStamp('partial', stamp || DASH)
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDuration(value) {
  const number = toNullableNumber(value)
  if (number == null) return ''
  if (number > 100) return `${(number / 1000).toFixed(1)}s`
  return `${number.toFixed(number % 1 === 0 ? 0 : 1)}s`
}

function formatTraceMs(value) {
  const number = toNullableNumber(value)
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
  const finmindRequested = parseNonNegativeCount(steps.finmindHydration?.requestedCodes)
  const finmindMissing = parseNonNegativeCount(steps.finmindHydration?.missingCodes)
  const finmindReady =
    finmindRequested == null || finmindMissing == null
      ? null
      : Math.max(0, finmindRequested - finmindMissing)
  const signalBatchCount = Array.isArray(steps.aiSignalsRepair?.batches)
    ? steps.aiSignalsRepair.batches.length
    : null
  const observationCount = toNullableNumber(steps.persistence?.observationCount)
  const aiBlindRowValue = steps.aiBlind?.skipped ? '—' : formatTraceMs(steps.aiBlind?.ms)
  const fallbackBrainStatusLabel = resolveFallbackBrainStatusLabel(steps.aiFallbackBrain?.status)
  const fallbackRowValue = fallbackBrainStatusLabel || formatTraceMs(steps.aiFallbackBrain?.ms)
  return [
    ['報價同步', steps.quoteSync?.ms],
    ['大盤指數', steps.indexFetch?.ms],
    [`FinMind ${finmindReady ?? DASH}/${finmindRequested ?? DASH}`, steps.finmindHydration?.ms],
    [resolveBlindTraceLabel(steps.aiBlind), aiBlindRowValue],
    [
      `主分析 AI${steps.aiMain?.firstDeltaMs ? ` · 首字 ${formatTraceMs(steps.aiMain.firstDeltaMs)}` : ''}`,
      steps.aiMain?.ms,
    ],
    [
      `STOCK_SIGNALS${steps.aiSignalsRepair?.triggered ? ` · ${signalBatchCount ?? DASH} 批` : ''}`,
      steps.aiSignalsRepair?.totalMs,
    ],
    ['策略大腦 fallback', fallbackRowValue],
    [`本機保存 · ${observationCount ?? DASH} 筆觀察`, steps.persistence?.ms],
  ].filter(([, ms]) => ms != null)
}

function renderAnalysisTraceDiagnostics(analysisTrace, { defaultOpen = false } = {}) {
  if (!analysisTrace) return null
  const rows = buildTraceRows(analysisTrace)
  return h(
    'details',
    {
      className: 'daily-analysis-diagnostics',
      'data-testid': 'daily-analysis-diagnostics',
      open: defaultOpen,
      style: {
        margin: '18px 0',
        padding: '14px 16px',
        border: '1px solid rgba(11, 18, 14, 0.12)',
        background: 'var(--bone-soft, #fafafa)',
      },
    },
    h(
      'summary',
      {
        className: 'caps',
        style: { cursor: 'pointer' },
      },
      `分析計時診斷 · ${formatTraceMs(analysisTrace.totalMs)}`
    ),
    h(
      'div',
      {
        style: {
          display: 'grid',
          gap: 8,
          marginTop: 12,
        },
      },
      rows.map(([label, value]) =>
        h(
          'div',
          {
            key: label,
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              gap: 16,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
            },
          },
          h('span', null, label),
          h('span', { className: 'num' }, value)
        )
      )
    )
  )
}

/**
 * @param {unknown} dailyReport
 * @returns {string}
 */
function formatDoneStepSub(dailyReport) {
  const report = asRecord(dailyReport)
  const duration = formatDuration(
    report.analysisDurationMs ||
      report.buildDurationMs ||
      report.generationMs ||
      report.elapsedMs ||
      report.durationMs ||
      report.durationSeconds
  )
  return [normalizeText(report.time), duration].filter(Boolean).join('·') || '有內容'
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPercent(value) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  const number = toNullableNumber(value && typeof value === 'object' ? value.hitRate : value)
  if (number == null) return DASH
  return `${Math.round(number)}%`
}

/**
 * @param {unknown} value
 * @param {{ decimals?: number, unit?: string, signed?: boolean }} [options]
 * @returns {string}
 */
function formatNumber(value, { decimals = 0, unit = '', signed = false } = {}) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  const number = toNullableNumber(value)
  if (number == null) return DASH
  const rounded = roundForSignedDisplay(number, decimals) ?? 0
  const formatted = rounded.toLocaleString('zh-TW', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  // 2026-06-02 W1-D-sign R2 · per Codex hostile review (codex-review-pr326-pr327-report.md §327 B1):
  // `formatNumber` is a general signed-number formatter used by
  // `foreignNetBuy` (億) and `portfolioFloat` (元). Showing `+0` for
  // neutral net buy / float misleads users that the position is
  // up-moving. Pct uses `>= 0` (zero loses sign was a real bug) but
  // general numbers stay `> 0` (zero is neutral, not positive).
  const prefix = signed && rounded > 0 ? '+' : ''
  return `${prefix}${formatted}${unit ? ` ${unit}` : ''}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPct(value) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  return formatSignedPct(value, 2, DASH)
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function resolveTone(value) {
  const number = toNullableNumber(value)
  if (number == null) return 'neutral'
  return number >= 0 ? 'pos' : 'neg'
}

/**
 * @param {unknown} value
 * @returns {0 | 1}
 */
function resolveOneDecimal(value) {
  const number = toNullableNumber(value)
  return number != null && number % 1 !== 0 ? 1 : 0
}

/**
 * @param {unknown} value
 * @returns {'高' | '中' | '低'}
 */
function normalizeWeight(value) {
  const raw = normalizeText(value).toLowerCase()
  if (['高', 'high', 'critical', 'danger', 'urgent', 'strong'].includes(raw)) return '高'
  if (['低', 'low', 'minor', 'weak'].includes(raw)) return '低'
  return '中'
}

/**
 * @param {unknown} item
 * @param {number} index
 * @returns {{ tag: string, body: string, weight: '高' | '中' | '低', ord: number } | null}
 */
function normalizePreviewRow(item, index) {
  const record = asRecord(item)
  const body = normalizeText(record.body || record.summary || record.reason || record.description)
  if (!body) return null
  return {
    tag: normalizeText(record.tag || record.category || record.type || record.title) || '事件',
    body,
    weight: normalizeWeight(record.weight || record.priority || record.severity || record.impact),
    ord: toNullableNumber(record.ord) ?? index + 1,
  }
}

// 畫面印出的預備分析列；DailyReportPanel 的報讀件數讀同一份（DAILY LOCK 契約 10.3）。
/**
 * @param {unknown} dailyReport
 * @param {unknown} previewEvents
 * @returns {Array<{ tag: string, body: string, weight: '高' | '中' | '低', ord: number }>}
 */
export function resolvePartialPreviewRows(dailyReport, previewEvents) {
  const report = asRecord(dailyReport)
  const resolvedPreviewEvents =
    Array.isArray(previewEvents) && previewEvents.length > 0
      ? previewEvents
      : Array.isArray(report.previewEvents)
        ? report.previewEvents
        : previewEvents
  return (
    Array.isArray(resolvedPreviewEvents)
      ? resolvedPreviewEvents.map(normalizePreviewRow).filter(Boolean)
      : resolveDailyPartialPreviewEvents(report)
  ).slice(0, 5)
}

// Phase 4A · use shared hit resolver (adds `mark` field support that
// PARTIAL already had — WAITING was the one missing it · now both
// share the same logic + closes the data drift Qwen finding S2).
const resolveHit = resolveAccountabilityHit

// PARTIAL-specific row — Phase 4A R2 (Codex R1 P1) — delegate to the
// state-specific normalizer in `accountabilityRow.js`. Pre-R2 wrapper
// reused the WAITING superset + overwrote `result` from `outcome`,
// which silently dropped `title`-only judgments and let WAITING-style
// `today_outcome` outrank the weekly `result`. The state-specific
// normalizer preserves the original PARTIAL field precedence.
const normalizeAccountabilityRow = normalizePartialAccountabilityRow

/**
 * @param {unknown} analysisHistory
 * @returns {Array<Record<string, any>>}
 */
function deriveAccountabilityRows(analysisHistory) {
  if (!Array.isArray(analysisHistory)) return []
  return analysisHistory
    .slice(0, 5)
    .map((report) => {
      const record = asRecord(report)
      const firstAssessment = Array.isArray(record.eventAssessments)
        ? asRecord(record.eventAssessments[0])
        : {}
      if (!Object.keys(firstAssessment).length) return null
      return {
        date: record.date || record.marketDate,
        ...firstAssessment,
      }
    })
    .filter(Boolean)
}

// Phase 4A · use shared summarizer (same hit semantics as WAITING).
const summarizeRows = summarizeAccountability

/**
 * @param {Array<{ hit: boolean | null }>} rows
 * @param {unknown} weeklyHitRate
 * @returns {{ hero: string, header: string }}
 */
function formatWeeklyLabels(rows, weeklyHitRate) {
  if (weeklyHitRate == null) return { hero: DASH, header: DASH }
  const summary = summarizeRows(rows)
  if (summary.total > 0) {
    return {
      hero: `${summary.hits} / ${summary.total}`,
      header: `${summary.hits} 中 ${summary.misses} 錯`,
    }
  }
  const pct = formatPercent(weeklyHitRate)
  return { hero: pct, header: pct === DASH ? DASH : `命中 ${pct}` }
}

/**
 * @param {unknown} marketSnapshot
 * @returns {Array<{ key: string, label: string, value: string, change: string, tone: 'pos' | 'warn' | 'neutral' | 'neg' }>}
 */
function resolveSnapshotRows(marketSnapshot) {
  const snapshot = asRecord(marketSnapshot)
  const anomalyCount = toNullableNumber(snapshot.anomalyCount)
  const anomalySummary = normalizeText(snapshot.anomalySummary)
  const portfolioFloatPct = formatPct(snapshot.portfolioFloatPct)
  const portfolioFloatCoverageNote = normalizeText(snapshot.portfolioFloatCoverageNote)
  const portfolioFloatChange =
    marketSnapshot == null
      ? ''
      : [portfolioFloatPct === DASH ? '' : portfolioFloatPct, portfolioFloatCoverageNote]
          .filter(Boolean)
          .join(' · ')
  const anomalyChange =
    anomalySummary || (anomalyCount === 0 && marketSnapshot != null ? '無異常' : '')

  return [
    {
      key: 'taiex',
      label: '加權指數',
      value:
        marketSnapshot == null
          ? DASH
          : [formatNumber(snapshot.taiexValue), formatPct(snapshot.taiexPct)]
              .filter((value) => value !== DASH)
              .join('  ') || DASH,
      change: '',
      tone: /** @type {'pos' | 'neg' | 'neutral'} */ (resolveTone(snapshot.taiexPct)),
    },
    {
      key: 'foreign',
      label: '外資買賣超',
      value:
        marketSnapshot == null
          ? DASH
          : formatNumber(snapshot.foreignNetBuy, {
              decimals: resolveOneDecimal(snapshot.foreignNetBuy),
              unit: '億',
              signed: true,
            }),
      change: normalizeText(snapshot.foreignNetBuyChange),
      tone: /** @type {'pos' | 'neg' | 'neutral'} */ (resolveTone(snapshot.foreignNetBuy)),
    },
    {
      key: 'portfolio',
      label: snapshot.portfolioFloatIsIntraday ? '你的今日浮動 盤中' : '你的今日浮動',
      value:
        marketSnapshot == null
          ? DASH
          : formatNumber(roundDecimal(snapshot.portfolioFloat, 0) ?? snapshot.portfolioFloat, {
              signed: true,
            }),
      change: portfolioFloatChange,
      tone: /** @type {'pos' | 'neg' | 'neutral'} */ (resolveTone(snapshot.portfolioFloat)),
    },
    {
      key: 'anomalies',
      label: '你的今日異常',
      value: marketSnapshot == null ? DASH : formatNumber(snapshot.anomalyCount, { unit: '檔' }),
      change: anomalyChange,
      tone: anomalyCount && anomalyCount > 0 ? 'warn' : 'neutral',
    },
  ]
}

/**
 * @param {{
 *   dailyReport?: Record<string, any> | null,
 *   reportDay?: string | null,
 *   weeklyAccountability?: Array<unknown> | null,
 *   analysisHistory?: Array<unknown>,
 *   weeklyHitRate?: number | null,
 *   marketSnapshot?: { taiexValue?: unknown, taiexPct?: unknown, foreignNetBuy?: unknown, portfolioFloat?: unknown, anomalyCount?: unknown } | null,
 *   previewEvents?: Array<unknown> | null,
 *   onStartAnalysis?: () => void,
 *   onReviewHoldings?: () => void,
 *   historyAction?: any,
 *   onDelayAnalysis?: () => void,
 *   analyzing?: boolean,
 *   stateToggle?: import('react').ReactNode,
 *   accuracyGateSlot?: import('react').ReactNode,
 *   analysisTrace?: Record<string, any> | null,
 *   runDisabledReason?: 'system-managed' | 'auto-confirm' | undefined,
 * }} props
 *
 * Optional accuracy-gate node mounted between stateToggle and step grid · isAccuracyBlocked = Boolean(accuracyGateSlot)
 */
export function DailyPartialState({
  dailyReport = null,
  // M/D of a report older than the last trading day; null for the current one.
  reportDay = null,
  weeklyAccountability = null,
  analysisHistory = [],
  weeklyHitRate = null,
  marketSnapshot = null,
  previewEvents = null,
  onStartAnalysis,
  onReviewHoldings,
  onDelayAnalysis,
  historyAction = null,
  analyzing = false,
  stateToggle = null,
  accuracyGateSlot = null,
  analysisTrace = null,
  runDisabledReason = undefined,
  // Phase 6.6 R3 batch 2 fix #1 (Charter P3 P1 · user-flagged 2026-05-23
  // "怎麼還有按鈕"): CTA visibility policy passed from parent. Without
  // this, the [開始 AI 分析 →] button rendered unconditionally — even
  // when the auto-confirm effect was firing successfully on mount per
  // decision 2026-04-11. Now the parent decides:
  //   - showStartButton=true  → render the manual override button
  //   - showStartButton=false → hide button (auto-handling owns the flow)
  //   - autoConfirmHint       → optional status copy when button is
  //                             hidden because auto-confirm is checking
  //                             or has just triggered
  ctaPolicy = null,
}) {
  const report = asRecord(dailyReport)
  const resolvedAnalysisTrace = resolveAnalysisTrace(report, analysisTrace)
  const resolvedMarketSnapshot = marketSnapshot ?? report.marketSnapshot ?? null
  const resolvedWeeklyHitRate = weeklyHitRate ?? report.weeklyHitRate ?? null
  const rawAccountability = Array.isArray(weeklyAccountability)
    ? weeklyAccountability
    : Array.isArray(report.weeklyAccountability)
      ? report.weeklyAccountability
      : deriveAccountabilityRows(analysisHistory)
  const accountabilityRows = rawAccountability
    .map(normalizeAccountabilityRow)
    .filter(Boolean)
    .slice(0, 5)
  const weeklyLabels = formatWeeklyLabels(accountabilityRows, resolvedWeeklyHitRate)
  const teaserRows = resolvePartialPreviewRows(report, previewEvents)
  const snapshotRows = resolveSnapshotRows(resolvedMarketSnapshot)
  const busy = analyzing ? 'true' : 'false'
  const inlineStatusText = buildInlineConfirmationStatus(report)
  const handleDelayAnalysis = onDelayAnalysis || onReviewHoldings
  const isAccuracyBlocked = Boolean(accuracyGateSlot)
  const isSystemManaged = runDisabledReason === 'system-managed'
  const systemManagedCopy = '目前不能從本頁手動啟動分析'
  const ctaPolicyShowsStart = !ctaPolicy || ctaPolicy.showStartButton !== false
  const showStartButton = ctaPolicyShowsStart && !isSystemManaged
  const statusCopy = isSystemManaged ? systemManagedCopy : ctaPolicy?.autoConfirmHint || '尚未確認'
  const isAutoRunning =
    !isSystemManaged && Boolean(ctaPolicy && ctaPolicy.showStartButton === false)
  const pdfAvailabilityCopy = '最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容。'
  const titleLeadBase = isSystemManaged
    ? `這份不是完整的資料確認版；${systemManagedCopy}。`
    : isAccuracyBlocked
      ? '準確性閘門未通過，原因見下方說明。'
      : isAutoRunning
        ? '這份不是完整的資料確認版，狀態見下方。'
        : '這份不是完整的資料確認版。可按下方按鈕開始 AI 分析。'
  const titleLead = `${titleLeadBase} ${pdfAvailabilityCopy}`

  return h(
    'section',
    {
      'data-testid': 'daily-partial-state',
      className: 'daily-partial-state',
      'aria-labelledby': 'daily-partial-title',
    },
    // Phase 6.6 R3 batch 2 #1.1 (Codex R6 P2): when the manual start
    // button is hidden by `ctaPolicy.showStartButton === false`, the
    // surrounding copy must not offer it. Pre-R6 the section lead, step
    // grid sub, and (below) teaser hero copy all still told the user to
    // press it — a user-visible contradiction with the hidden button.
    h(DailyRitualSectionTitle, {
      id: 'daily-partial-title',
      kicker: PARTIAL_KICKER,
      title: '不是完整確認版。',
      lead: titleLead,
    }),
    stateToggle,
    accuracyGateSlot
      ? h('div', { 'data-testid': 'daily-partial-accuracy-gate-slot' }, accuracyGateSlot)
      : null,
    h(
      'div',
      {
        className: 'daily-ritual-step-grid daily-partial-step-grid',
        'data-testid': 'daily-partial-step-grid',
      },
      [
        ['1', 'done', '已有報告內容', formatDoneStepSub(report)],
        [
          '2',
          !showStartButton ? 'active' : 'todo',
          'AI 分析',
          isSystemManaged ? systemManagedCopy : !showStartButton ? '狀態見下方' : '可手動開始',
        ],
      ].map(([n, state, title, sub]) =>
        h(DailyRitualStep, {
          key: n,
          n,
          state: /** @type {'todo' | 'active' | 'done'} */ (state),
          title,
          sub,
        })
      )
    ),
    renderAnalysisTraceDiagnostics(resolvedAnalysisTrace, { defaultOpen: analyzing }),
    h(
      'div',
      {
        className: 'daily-partial-hero-grid',
        'data-testid': 'daily-partial-hero-grid',
        style: {
          '--daily-partial-hero-columns': 'minmax(0, 1.15fr) minmax(0, 1fr)',
        },
      },
      h(
        'div',
        {
          className: 'daily-partial-hero',
          'data-testid': 'daily-ritual-hero',
          style: { background: 'var(--ink)', color: 'var(--bone-soft)' },
        },
        h(
          'div',
          { className: 'daily-partial-status-row' },
          h('span', { className: 'daily-partial-status-dot', 'aria-hidden': true }),
          h(
            'span',
            {
              key: `daily-partial-inline-status-${report.analysisStage || 'pending'}`,
              role: 'status',
              'aria-live': 'polite',
              className: 'caps daily-ready-status-inline-text daily-partial-status-inline-text',
              style: INLINE_CONFIRMATION_STATUS_STYLE,
            },
            inlineStatusText
          ),
          h(
            'div',
            { className: 'caps daily-partial-status' },
            formatStatusStamp(report.date, report.time)
          )
        ),
        h(
          'h3',
          { className: 'serif daily-partial-hero-title' },
          teaserRows.length
            ? [
                `本週 AI 命中 ${weeklyLabels.hero}。`,
                h('br', { key: 'break' }),
                '目前',
                h(
                  'span',
                  { key: 'accent', className: 'daily-partial-hero-accent' },
                  ` 有 ${teaserRows.length} 件事 `
                ),
                '等你看。',
              ]
            : `本週 AI 命中 ${weeklyLabels.hero}。`
        ),
        h(
          'p',
          { className: 'daily-partial-hero-copy' },
          reportDay && teaserRows.length
            ? `這份是 ${reportDay} 的報告。`
            : isSystemManaged
              ? teaserRows.length
                ? `${systemManagedCopy}。先看看今天值不值得花 8 分鐘。`
                : `${systemManagedCopy}。目前沒有列出值得看的事。`
              : !showStartButton
                ? teaserRows.length
                  ? '這份不是完整的資料確認版。先看看今天值不值得花 8 分鐘。'
                  : '目前沒有列出值得看的事。'
                : teaserRows.length
                  ? '先看看今天值不值得花 8 分鐘。'
                  : '目前沒有列出值得看的事。'
        ),
        !teaserRows.length
          ? h(
              'p',
              { className: 'daily-partial-hero-copy daily-partial-hero-ritual-copy' },
              isSystemManaged
                ? systemManagedCopy
                : !showStartButton
                  ? '這份不是完整的資料確認版。'
                  : '可以從這裡手動開始 AI 分析。'
            )
          : null,
        h(
          'div',
          {
            className: 'daily-partial-hero-actions',
            'data-testid': 'daily-partial-hero-action-row',
            'aria-busy': busy,
          },
          // Phase 6.6 R3 batch 2 fix #1: gate the manual start button
          // behind `ctaPolicy.showStartButton`. When the parent already
          // dispatched auto-confirm (per decision 2026-04-11), this
          // button is redundant — render an auto-handling status pill
          // instead.
          !showStartButton
            ? h(
                'div',
                {
                  className: 'daily-partial-auto-confirm-status',
                  'data-testid': isSystemManaged
                    ? 'daily-partial-system-managed-status'
                    : 'daily-partial-auto-confirm-status',
                  role: 'status',
                  'aria-live': 'polite',
                },
                statusCopy
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'btn cta daily-partial-start',
                  'data-testid': 'daily-partial-start-cta',
                  onClick: onStartAnalysis,
                  disabled: analyzing,
                },
                analyzing ? '分析中...' : '開始 AI 分析 →'
              ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn ghost daily-partial-review',
              'data-testid': 'daily-partial-review-holdings-cta',
              onClick: onReviewHoldings,
              disabled: analyzing,
            },
            '看部位再決定'
          )
        )
      ),
      h(
        'aside',
        {
          className: 'daily-partial-snapshot',
          'data-testid': 'daily-partial-market-snapshot',
        },
        h('div', { className: 'caps' }, '今日速覽'),
        h(
          'div',
          { className: 'daily-partial-metric-grid' },
          snapshotRows.map((row) =>
            h(
              'div',
              { key: row.key, className: 'daily-partial-metric-row' },
              h('div', { className: 'caps daily-partial-metric-label' }, row.label),
              h(
                'div',
                {
                  className: ['num', 'daily-partial-metric-value', row.tone].join(' '),
                  'data-testid': `daily-partial-metric-${row.key}`,
                },
                row.value
              ),
              row.change
                ? h(
                    'div',
                    {
                      className: ['daily-partial-metric-change', row.tone].join(' '),
                      'data-testid': `daily-partial-metric-change-${row.key}`,
                    },
                    row.change
                  )
                : null
            )
          )
        )
      )
    ),
    h(
      'section',
      { className: 'daily-partial-accountability' },
      h(
        'div',
        { className: 'daily-partial-section-head' },
        h('div', { className: 'caps' }, `本週 AI 課責 · 5 日 · ${weeklyLabels.header}`),
        h('div', { className: 'caps daily-partial-muted' }, '不藏錯才會進化')
      ),
      accountabilityRows.length
        ? h(
            'div',
            {
              className: 'daily-partial-table',
              role: 'table',
              'aria-label': '本週 AI 課責',
              'data-testid': 'daily-partial-accountability-table',
            },
            accountabilityRows.map((row) =>
              h(
                'div',
                {
                  key: `${row.date}-${row.judgment}-${row.result}`,
                  className: 'daily-partial-table-row',
                  role: 'row',
                },
                h('div', { role: 'cell', className: 'num daily-partial-date-cell' }, row.date),
                h('div', { role: 'cell', className: 'serif daily-partial-judgment' }, row.judgment),
                h('div', { role: 'cell', className: 'daily-partial-result' }, row.result),
                h(
                  'div',
                  {
                    role: 'cell',
                    className: [
                      'daily-partial-check',
                      row.hit === true ? 'is-hit' : row.hit === false ? 'is-miss' : '',
                    ].join(' '),
                  },
                  row.hit === true ? '✓' : row.hit === false ? '✗' : DASH
                )
              )
            )
          )
        : h(
            'div',
            {
              className: 'daily-partial-empty',
              'data-testid': 'daily-partial-empty-accountability',
            },
            '沒有可顯示的本週課責紀錄'
          ),
      h(
        'p',
        { className: 'editorial-pullquote daily-partial-self-statement' },
        resolveSelfStatement(accountabilityRows)
      )
    ),
    h(
      'section',
      { className: 'daily-partial-teasers' },
      h(
        'div',
        { className: 'daily-partial-section-head' },
        h('div', { className: 'caps' }, 'AI 預備分析'),
        h('div', { className: 'caps daily-partial-muted' }, TEASER_ONLY_LABEL)
      ),
      teaserRows.length
        ? h(
            'div',
            {
              className: 'daily-partial-preview-list daily-partial-preview-card-grid',
              role: 'list',
              'data-testid': 'daily-partial-preview-list',
            },
            teaserRows.map((teaser, index) =>
              h(
                'div',
                {
                  key: `${teaser.ord}-${teaser.tag}-${teaser.body}`,
                  className: 'daily-partial-preview-row daily-partial-preview-card',
                  role: 'listitem',
                },
                h(
                  'div',
                  { className: 'num daily-partial-preview-ord' },
                  String(index + 1).padStart(2, '0')
                ),
                h('div', { className: 'caps daily-partial-preview-tag' }, teaser.tag),
                h('div', { className: 'serif daily-partial-preview-body' }, teaser.body),
                h(
                  'div',
                  { className: `num daily-partial-weight weight-${teaser.weight}` },
                  teaser.weight
                )
              )
            )
          )
        : h(
            'div',
            { className: 'daily-partial-empty', 'data-testid': 'daily-partial-empty-preview' },
            '沒有可顯示的預備分析'
          )
    ),
    h(
      'section',
      { className: 'daily-partial-conclusion' },
      h('div', { className: 'caps daily-partial-muted' }, '總體結論'),
      h('p', { className: 'serif daily-partial-conclusion-copy' }, PARTIAL_CONCLUSION)
    ),
    h('p', { className: 'editorial-pullquote daily-partial-pullquote' }, PARTIAL_PULLQUOTE),
    h(
      'div',
      {
        className: 'daily-partial-action-row',
        'data-testid': 'daily-partial-action-row',
        'aria-busy': busy,
      },
      h(
        'div',
        null,
        h(
          'div',
          { className: 'caps' },
          isSystemManaged
            ? '今日儀式 · 目前不能手動啟動'
            : !showStartButton
              ? '今日儀式 · 尚未完成'
              : '今日儀式 · 可手動開始'
        ),
        h(
          'div',
          { className: 'serif daily-partial-action-copy' },
          isSystemManaged
            ? systemManagedCopy
            : !showStartButton
              ? '這份不是完整的資料確認版。'
              : '可以從這裡手動開始 AI 分析'
        )
      ),
      historyAction,
      // Phase 6.6 R3 batch 2 fix #1: same ctaPolicy.showStartButton gate
      // for the secondary bottom action row. When auto-confirm is
      // handling, neither "稍後再看" (delay) nor "開始 AI 分析" (start)
      // is meaningful — replace with quiet status indicator.
      !showStartButton
        ? h(
            'div',
            {
              className: 'daily-partial-auto-confirm-status',
              'data-testid': isSystemManaged
                ? 'daily-partial-action-system-managed-status'
                : 'daily-partial-action-auto-confirm-status',
              role: 'status',
              'aria-live': 'polite',
            },
            statusCopy
          )
        : h(
            'div',
            { className: 'daily-partial-action-buttons' },
            h(
              'button',
              {
                type: 'button',
                className: 'btn ghost daily-partial-delay',
                'data-testid': 'daily-partial-delay-cta',
                onClick: handleDelayAnalysis,
                disabled: analyzing,
              },
              '稍後再看'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn primary daily-partial-action-start',
                'data-testid': 'daily-partial-action-start-cta',
                onClick: onStartAnalysis,
                disabled: analyzing,
                'aria-label': '開始 AI 分析（行動列）',
              },
              analyzing ? '分析中...' : '開始 AI 分析 →'
            )
          )
    )
  )
}

export default DailyPartialState
