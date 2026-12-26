// @ts-check
import { inferAnalysisStatus, normalizeAnalysisStatus } from './analysisStatus.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { isFixedMarketNote } from './fixedMarketNote.js'
import { parseNonNegativeCount, toNullableNumber } from './numericUtils.js'
import { normalizeStockSignalLabel } from './stockSignalContract.js'

export const DAILY_REPORT_USABLE_TIER = Object.freeze({
  FULL: 'full',
  SUMMARY: 'summary',
  DATA_ONLY: 'data-only',
  UNUSABLE: 'unusable',
})

const USABLE_TIER_RANK = Object.freeze({
  [DAILY_REPORT_USABLE_TIER.FULL]: 4,
  [DAILY_REPORT_USABLE_TIER.SUMMARY]: 3,
  [DAILY_REPORT_USABLE_TIER.DATA_ONLY]: 2,
  [DAILY_REPORT_USABLE_TIER.UNUSABLE]: 1,
})

// Audit Phase 2B C1 (Codex enumeration) — charter contract is
// `t1-confirmed > t0-preliminary > legacy`. Previous order had
// `legacy: 2` ranked above `t0-preliminary: 1`, so same-day same-tier
// selection silently picked an old legacy report over a real
// preliminary run. Restore the canonical ordering so users see
// today's preliminary report ahead of yesterday's legacy archive.
const ANALYSIS_STAGE_RANK = Object.freeze({
  't1-confirmed': 3,
  't0-preliminary': 2,
  legacy: 1,
})

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function asText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function hasNonEmptyObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.keys(value).length > 0
}

function hasAiError(report) {
  const error = report?.aiError
  if (!error) return false
  if (typeof error === 'string') return error.trim().length > 0
  if (typeof error !== 'object' || Array.isArray(error)) return true
  return hasNonEmptyObject(error)
}

/**
 * True when a report's FinMind numeric datasets are CONFIRMED complete for the
 * day AND it carries per-stock rows — i.e. the post-close numbers are done even
 * though the AI narrative sub-step may have failed (aiError / analysisStatus
 * 'failed', e.g. the 2026-06-25→ AI auth outage). This is the NARROW carve-out
 * that lets a numerically-complete-but-AI-less day still surface as DATA_ONLY
 * (never SUMMARY/FULL — no aiInsight, so PDF export + READY headline stay
 * blocked). Gated on the explicit `confirmed` marker (NOT merely
 * confirmedDatasets>0) so an intraday/preliminary snapshot is never surfaced,
 * per the post-close freshness contract R2.
 */
export function isFinmindConfirmedDataComplete(report) {
  const record = asRecord(report)
  if (!record) return false
  const confirmation = asRecord(record.finmindConfirmation)
  const confirmed =
    asText(confirmation?.status) === 'confirmed' ||
    confirmation?.coreConfirmed === true ||
    confirmation?.fullConfirmed === true
  if (!confirmed) return false
  return hasNonEmptyArray(record.stockBreakdownRows) || hasNonEmptyArray(record.changes)
}

export function isDiagnosticDailyReport(report) {
  const record = asRecord(report)
  if (!record) return false
  // Explicit manual diagnostic marker wins — the FinMind carve-out below does
  // NOT rescue a report a human/pipeline deliberately flagged diagnostic.
  if (record.historyVisibility === 'diagnostic') return true
  if (isFixedFormatDailyReport(record)) {
    return record._diagnosticOnly === true || record.analysisStatus === 'failed'
  }
  // A FinMind-confirmed day with numeric rows is NOT diagnostic even if the AI
  // step failed (_diagnosticOnly / analysisStatus 'failed') — it carries real
  // post-close data the surface must show (freshness contract R1/R4), so it is
  // not filtered out by excludeDiagnostic selectors.
  if (isFinmindConfirmedDataComplete(record)) return false
  if (record._diagnosticOnly === true) return true
  if (record.analysisStatus === 'failed') return true
  return false
}

function hasNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0
}

const CANONICAL_STOCK_SIGNAL_ROW_KINDS = new Set(['ai', 'fallback', 'error', 'legacy'])
const ERROR_STOCK_SIGNAL_STATUSES = new Set([
  'ai-batch-failed',
  'invalid-ai-label',
  'missing-ai-signal',
])
const FALLBACK_STOCK_SIGNAL_STATUSES = new Set([
  'disabled-by-flag',
  'missing-ai-row',
  'no-signal-for-this-stock',
])

function rowStatuses(record) {
  return [record.aiStatus, record.signalStatus, record.coverageStatus, record.status]
    .map(asText)
    .filter(Boolean)
}

function acceptedRowKindSet(acceptedRowKinds) {
  return new Set(
    (Array.isArray(acceptedRowKinds) ? acceptedRowKinds : ['ai'])
      .map((kind) => asText(kind).toLowerCase())
      .filter(Boolean)
  )
}

function resolveAiInsight(report) {
  return asText(report?.aiInsight || report?.insight)
}

export function inferRowKind(row) {
  const record = asRecord(row)
  if (!record) return 'legacy'

  const explicitRowKind = asText(record.rowKind).toLowerCase()
  if (CANONICAL_STOCK_SIGNAL_ROW_KINDS.has(explicitRowKind)) return explicitRowKind
  if (explicitRowKind === 'signal') return 'ai'

  if (record.parserError || record.parseError) return 'error'

  const statuses = rowStatuses(record)
  if (statuses.some((status) => ERROR_STOCK_SIGNAL_STATUSES.has(status))) return 'error'

  const fallbackReason = asText(record.fallbackReason)
  if (fallbackReason === 'ai-batch-failed') return 'error'
  if (fallbackReason) return 'fallback'

  if (statuses.some((status) => FALLBACK_STOCK_SIGNAL_STATUSES.has(status))) return 'fallback'

  if (normalizeStockSignalLabel(record.signal) && statuses.some((status) => status === 'ok')) {
    return 'ai'
  }

  if (statuses.some((status) => status === 'legacy-missing-ai')) return 'legacy'

  return 'legacy'
}

export function countAcceptedStockSignalRows(report, acceptedRowKinds = ['ai']) {
  const rows = Array.isArray(report?.stockBreakdownRows) ? report.stockBreakdownRows : []
  const acceptedKinds = acceptedRowKindSet(acceptedRowKinds)
  if (acceptedKinds.size === 0) return 0
  return rows.filter((row) => {
    const record = asRecord(row)
    if (!record) return false
    if (!acceptedKinds.has(inferRowKind(record))) return false
    return Boolean(normalizeStockSignalLabel(record.signal))
  }).length
}

function countValidSignalRows(report) {
  return countAcceptedStockSignalRows(report, ['ai'])
}

export function getDailyReportStockSignalValidCount(report) {
  const meta = asRecord(report?.stockSignalMeta)
  const metaValidCount = parseNonNegativeCount(meta?.validCount) ?? 0
  if (metaValidCount > 0) return metaValidCount
  return countValidSignalRows(report)
}

// Audit Phase 2A R2 (Codex P1 #1 + #2, Qwen Fix 4) — strict trust gate.
// Three independent guards close all minting bypasses:
//   1. Explicit legacy sources are rejected outright.
//   2. If `stockBreakdownRows` is populated and `countValidSignalRows`
//      returns 0, ALL rows are fallback/error/legacy-missing-ai. Stale
//      meta cannot override this row-level evidence — reject.
//   3. The rowless fallback (no `stockBreakdownRows` array, or empty
//      array) only accepts meta count for the explicit genuine source
//      allow-list. Unknown / unset / `ai-batch-failed` /
//      `missing-stock-signals-block` sources fail closed.
const LEGACY_AI_STOCK_SIGNAL_SOURCES = new Set(['legacy-upgrade', 'legacy-t1-compatible'])
const GENUINE_AI_STOCK_SIGNAL_SOURCES = new Set([
  'ai-stock-signals',
  'ai-stock-signals-batched',
  'ai-stock-signals-partial',
  // Audit Phase 2A R4 (Qwen R2 P1) — `stockSignalBatchRunner.js:388`
  // mints this source when the split-batch retry succeeds for large
  // portfolios (targets > STOCK_SIGNALS_SPLIT_BATCH_SIZE). Genuine AI
  // output; missing from the R2 allow-list caused false-positive
  // FULL → SUMMARY demotion when split-batch succeeded.
  'ai-stock-signals-batched-split',
])

export function hasGenuineAiStockSignals(report) {
  if (isFixedFormatDailyReport(report)) return false
  const meta = asRecord(report?.stockSignalMeta)
  if (!meta) return false
  const source = asText(meta.source)
  if (LEGACY_AI_STOCK_SIGNAL_SOURCES.has(source)) return false
  const rows = Array.isArray(report?.stockBreakdownRows) ? report.stockBreakdownRows : []
  const rowsValidCount = countValidSignalRows(report)
  if (rowsValidCount > 0) return true
  // Rows present but all fallback/error/legacy-missing-ai. Stale meta
  // cannot mint FULL on top of explicit row-level failure.
  if (rows.length > 0) return false
  // Rowless pre-normalization shape. Only the explicit genuine source
  // allow-list is trusted to mint FULL purely from meta count.
  if (GENUINE_AI_STOCK_SIGNAL_SOURCES.has(source)) {
    return (parseNonNegativeCount(meta?.validCount) ?? 0) > 0
  }
  return false
}

function hasFundamentalEvidence(report) {
  if ((parseNonNegativeCount(report?.finmindDataCount) ?? 0) > 0) return true
  if (asText(report?.fundamentalSummary || report?.fundamentalInsight)) return true
  if (hasNonEmptyObject(report?.fundamentals)) return true
  if (hasNonEmptyArray(report?.fundamentals)) return true
  if (hasNonEmptyArray(report?.taiwanMarketSignals)) return true

  const finmind = asRecord(report?.finmind)
  if (
    finmind &&
    [
      'institutional',
      'valuation',
      'revenue',
      'balanceSheet',
      'cashFlow',
      'shareholding',
      'margin',
    ].some((key) => hasNonEmptyArray(finmind[key]))
  ) {
    return true
  }

  const confirmation = asRecord(report?.finmindConfirmation)
  return (toNullableNumber(confirmation?.confirmedDatasets) ?? 0) > 0
}

export function getReportUsableTier(report) {
  const record = asRecord(report)
  if (!record) return DAILY_REPORT_USABLE_TIER.UNUSABLE

  if (isFixedFormatDailyReport(record)) {
    const fixedStatus = normalizeAnalysisStatus(record.analysisStatus, 'succeeded')
    if (hasAiError(record) || ['pending', 'running', 'failed'].includes(fixedStatus)) {
      return DAILY_REPORT_USABLE_TIER.UNUSABLE
    }
    if (isFixedMarketNote(record.fixedMarketNote)) {
      if (fixedStatus === 'succeeded') return DAILY_REPORT_USABLE_TIER.FULL
      if (fixedStatus === 'partial') return DAILY_REPORT_USABLE_TIER.SUMMARY
      return DAILY_REPORT_USABLE_TIER.DATA_ONLY
    }
    if (hasNonEmptyArray(record.changes)) return DAILY_REPORT_USABLE_TIER.DATA_ONLY
    return DAILY_REPORT_USABLE_TIER.UNUSABLE
  }

  const aiInsight = resolveAiInsight(record)
  const stockSignalMeta = asRecord(record.stockSignalMeta)
  const analysisStatus = normalizeAnalysisStatus(
    record.analysisStatus,
    inferAnalysisStatus({
      aiInsight,
      aiError: record.aiError,
      stockSignalMeta,
    })
  )
  const validCount = getDailyReportStockSignalValidCount(record)

  // A FinMind-confirmed day with numeric rows is exempt from the aiError/failed
  // early-out so it falls through to the DATA_ONLY tier below (~line 258): the
  // numbers are complete, only the AI narrative failed. In-flight
  // ('pending'/'running') reports are NEVER exempt — they stay UNUSABLE so a
  // still-running day can't surface early.
  const finmindComplete = isFinmindConfirmedDataComplete(record)
  if (hasAiError(record) && !finmindComplete) return DAILY_REPORT_USABLE_TIER.UNUSABLE
  if (['pending', 'running'].includes(analysisStatus)) {
    return DAILY_REPORT_USABLE_TIER.UNUSABLE
  }
  if (analysisStatus === 'failed' && !finmindComplete) {
    return DAILY_REPORT_USABLE_TIER.UNUSABLE
  }
  // Audit Phase 2A (Codex A1+A2 / Qwen A5) — FULL tier now requires
  // GENUINE AI stock signals, not just any non-zero validCount. The
  // previous gate allowed legacy reports with `legacy-missing-ai`
  // placeholder rows to mint FULL tier (via the removed `validCount: 1`
  // upgrade), so users saw fake "順風 +X%" verdicts for stocks AI
  // never analyzed. Legacy reports with insight but no genuine signals
  // now route to SUMMARY (insight-only) tier.
  if (
    analysisStatus === 'succeeded' &&
    validCount > 0 &&
    aiInsight &&
    hasGenuineAiStockSignals(record)
  ) {
    return DAILY_REPORT_USABLE_TIER.FULL
  }
  if (aiInsight && ['partial', 'succeeded'].includes(analysisStatus)) {
    return DAILY_REPORT_USABLE_TIER.SUMMARY
  }
  if (validCount > 0 || hasFundamentalEvidence(record)) return DAILY_REPORT_USABLE_TIER.DATA_ONLY
  return DAILY_REPORT_USABLE_TIER.UNUSABLE
}

export function isFullUsableDailyReport(report) {
  return getReportUsableTier(report) === DAILY_REPORT_USABLE_TIER.FULL
}

export function isSummaryUsableDailyReport(report) {
  return getReportUsableTier(report) === DAILY_REPORT_USABLE_TIER.SUMMARY
}

/**
 * Whether the report has enough substance to render a meaningful PDF export.
 * True for FULL (genuine AI stock signals + aiInsight) and SUMMARY (aiInsight
 * without genuine signals). DATA_ONLY and UNUSABLE are still blocked because
 * a PDF without any AI commentary would be misleading.
 *
 * User contract (dogfood session 2026-06-09): "在隔日開盤以前都可以點擊
 * 輸出 PDF 或者看收盤分析…還有過往的收盤分析也不能輸出 PDF 是怎麼回事".
 * The strict `isFullUsableDailyReport` gate blocked any past archive that
 * never reached FULL tier (3 of the 6 selectable archive dates on jcv-dev
 * 2026-06-09 were PARTIAL = SUMMARY tier here). Past SUMMARY archives still
 * have aiInsight — readable as a PDF — so they should export.
 */
export function isExportableDailyReport(report) {
  const tier = getReportUsableTier(report)
  return tier === DAILY_REPORT_USABLE_TIER.FULL || tier === DAILY_REPORT_USABLE_TIER.SUMMARY
}

const RAW_REPORT_PARENT = new WeakMap()

/**
 * Resolve the original source report object by following provenance links recorded when
 * `withDailyReportUsability` wraps a candidate report. Stops at the first match in `sourceMap`.
 */
export function resolveReportSource(report, sourceMap) {
  let current = report
  const visited = new Set()
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    if (sourceMap && sourceMap.has(current)) return sourceMap.get(current)
    current = RAW_REPORT_PARENT.get(current) || null
  }
  return null
}

export function withDailyReportUsability(report) {
  const record = asRecord(report)
  if (!record) return report
  const usableTier = getReportUsableTier(record)
  const wrapped = {
    ...record,
    usableTier,
    usable: usableTier !== DAILY_REPORT_USABLE_TIER.UNUSABLE,
    canonical: usableTier === DAILY_REPORT_USABLE_TIER.FULL,
  }
  RAW_REPORT_PARENT.set(wrapped, record)
  return wrapped
}

function normalizeDateKey(value) {
  return asText(value).replace(/-/g, '/').slice(0, 10)
}

function reportDateKey(report) {
  return normalizeDateKey(report?.marketDate || report?.displayDate || report?.date)
}

function reportSortValue(report) {
  const id = toNullableNumber(report?.id) ?? 0
  if (id > 0) return id
  const date = Date.parse(
    asText(report?.generatedAt) || asText(report?.marketDate) || asText(report?.date)
  )
  return Number.isFinite(date) ? date : 0
}

function reportDateSortValue(report) {
  const rawDate =
    asText(report?.marketDate) ||
    asText(report?.displayDate) ||
    asText(report?.date) ||
    asText(report?.generatedAt)
  if (!rawDate) return 0
  const date = Date.parse(rawDate.replace(/\//g, '-'))
  return Number.isFinite(date) ? date : 0
}

function reportFingerprint(report) {
  if (report?.id) return `id:${report.id}`
  const date = report?.marketDate || report?.displayDate || report?.date || ''
  const timestamp = report?.generatedAt || ''
  return `fp:${date}|${timestamp}`
}

/**
 * Later write of the same report: the 22:55 confirmation keeps the 22:35 id, so an id alone
 * cannot tell the two versions apart.
 */
export function isNewerVersionOfSameReport(next, prev) {
  if (!next || !prev || !next.id || String(next.id) !== String(prev.id)) return false
  const stageDelta =
    (ANALYSIS_STAGE_RANK[asText(next.analysisStage)] || 0) -
    (ANALYSIS_STAGE_RANK[asText(prev.analysisStage)] || 0)
  if (stageDelta !== 0) return stageDelta > 0
  const nextAt = Date.parse(asText(next.generatedAt))
  const prevAt = Date.parse(asText(prev.generatedAt))
  return Number.isFinite(nextAt) && Number.isFinite(prevAt) && nextAt > prevAt
}

export function isSameDailyReportVersion(left, right) {
  if (!left || !right) return !left && !right
  return (
    left.id === right.id &&
    !isNewerVersionOfSameReport(left, right) &&
    !isNewerVersionOfSameReport(right, left)
  )
}

function tierMatchesRequiredLevel(tier, requiredLevel) {
  if (requiredLevel === 'any') return true
  if (requiredLevel === 'data-only') return tier !== DAILY_REPORT_USABLE_TIER.UNUSABLE
  if (requiredLevel === 'summary') {
    return (USABLE_TIER_RANK[tier] || 0) >= USABLE_TIER_RANK[DAILY_REPORT_USABLE_TIER.SUMMARY]
  }
  return tier === DAILY_REPORT_USABLE_TIER.FULL
}

export function isUsableDailyReport(
  report,
  requiredLevel = 'full',
  { excludeDiagnostic = true } = {}
) {
  if (excludeDiagnostic && isDiagnosticDailyReport(report)) return false
  return tierMatchesRequiredLevel(getReportUsableTier(report), requiredLevel)
}

export function filterDailyReportsByUsability(
  reports = [],
  { requiredLevel = 'full', excludeDiagnostic = true } = {}
) {
  return (Array.isArray(reports) ? reports : []).filter((report) =>
    isUsableDailyReport(report, requiredLevel, { excludeDiagnostic })
  )
}

export function compareDailyReportsByCanonicalPriority(left, right) {
  const dateDelta = reportDateSortValue(right) - reportDateSortValue(left)
  if (dateDelta !== 0) return dateDelta
  const leftTier = getReportUsableTier(left)
  const rightTier = getReportUsableTier(right)
  const tierDelta = (USABLE_TIER_RANK[rightTier] || 0) - (USABLE_TIER_RANK[leftTier] || 0)
  if (tierDelta !== 0) return tierDelta
  const stageDelta =
    (ANALYSIS_STAGE_RANK[asText(right?.analysisStage)] || 0) -
    (ANALYSIS_STAGE_RANK[asText(left?.analysisStage)] || 0)
  if (stageDelta !== 0) return stageDelta
  return reportSortValue(right) - reportSortValue(left)
}

export function selectLatestDailyReport({
  dailyReport = null,
  history = [],
  preferredDate = null,
  requiredLevel = 'full',
  excludeDiagnostic = true,
} = {}) {
  const newestByFingerprint = new Map()
  ;[dailyReport, ...(Array.isArray(history) ? history : [])]
    .filter((report) => report && typeof report === 'object' && !Array.isArray(report))
    .filter((report) => !excludeDiagnostic || !isDiagnosticDailyReport(report))
    .forEach((report) => {
      const key = reportFingerprint(report)
      const kept = newestByFingerprint.get(key)
      if (!kept || isNewerVersionOfSameReport(report, kept)) newestByFingerprint.set(key, report)
    })
  const candidates = [...newestByFingerprint.values()].map((report) =>
    withDailyReportUsability(report)
  )

  const normalizedPreferredDate = normalizeDateKey(preferredDate)
  const scopedCandidates = normalizedPreferredDate
    ? candidates.filter((report) => reportDateKey(report) === normalizedPreferredDate)
    : candidates
  return scopedCandidates.reduce((best, current) => {
    if (!tierMatchesRequiredLevel(getReportUsableTier(current), requiredLevel)) return best
    if (!best) return current
    return compareDailyReportsByCanonicalPriority(best, current) <= 0 ? best : current
  }, null)
}
