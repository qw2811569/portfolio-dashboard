// @ts-check
/**
 * W2 · 2026-06-03 — Daily report surface selector.
 *
 * Single entry point for UI surfaces (DailyReportPanel current/archive view,
 * PDF export, DashboardPanel headline). Wraps the underlying primitive
 * `selectLatestDailyReport` from dailyReportContract and adds:
 *
 *   - intent-aware required tier + in-flight handling
 *   - `renderContext` bundle (report + dateKeys + snapshot tiers + portfolio meta)
 *   - `isPrintable` / `isExportable` split (Codex pre-flight §C5)
 *   - `exportBlockReason` for cross-date archive PDF (Cluster C Stage 1)
 *
 * Persistence / bootstrap / snapshot paths must keep using the lower-level
 * `resolveRuntimeDailyReport()` — DO NOT delegate them to surface intents
 * (Codex pre-flight §Step 2 P0 risk: in-flight pending could be saved as
 * canonical, or archive disclaimer could leak into storage sync).
 *
 * See `docs/decisions/2026-06-03-daily-surface-selector.md` for the contract.
 */

import {
  isExportableDailyReport,
  isFullUsableDailyReport,
  isUsableDailyReport,
  selectLatestDailyReport,
} from './dailyReportContract.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { resolveRuntimeDailyReport } from './dailyReportRuntimeSelection.js'

export const DAILY_SURFACE_INTENT = Object.freeze({
  TODAY: 'today',
  ARCHIVE_PREVIEW: 'archive-preview',
  EXPORT_PDF: 'export-pdf',
  DASHBOARD_HEADLINE: 'dashboard-headline',
  PROMPT_TEMPLATE: 'prompt-template',
})

const KNOWN_INTENTS = new Set(Object.values(DAILY_SURFACE_INTENT))

const SNAPSHOT_TIER = Object.freeze({
  CURRENT: 'current',
  HISTORICAL: 'historical',
  NONE: 'none',
})

const SOURCE_TIER = Object.freeze({
  FULL: 'full',
  SUMMARY: 'summary',
  DATA_ONLY: 'data-only',
  IN_FLIGHT: 'in-flight',
  DIAGNOSTIC: 'diagnostic',
  NONE: 'none',
})

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeDateKey(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/-/g, '/').slice(0, 10)
}

/**
 * @param {any} report
 * @returns {string}
 */
function reportDateKeyOf(report) {
  if (!report || typeof report !== 'object') return ''
  return normalizeDateKey(report.marketDate || report.displayDate || report.date || '')
}

/**
 * @param {any} report
 * @returns {string}
 */
function analysisStageOf(report) {
  if (!report || typeof report !== 'object') return ''
  const stage = report.analysisStage
  return typeof stage === 'string' ? stage : ''
}

/**
 * @param {any} report
 * @returns {string}
 */
function analysisStatusOf(report) {
  if (!report || typeof report !== 'object') return ''
  const status = report.analysisStatus
  return typeof status === 'string' ? status : ''
}

/**
 * @param {any} report
 * @returns {boolean}
 */
function isInFlight(report) {
  const status = analysisStatusOf(report)
  return status === 'pending' || status === 'running'
}

/**
 * @param {any} report
 * @returns {'full' | 'summary' | 'data-only' | 'in-flight' | 'diagnostic' | 'none'}
 */
function tierOf(report) {
  if (!report) return SOURCE_TIER.NONE
  if (isInFlight(report)) return SOURCE_TIER.IN_FLIGHT
  if (isFullUsableDailyReport(report)) return SOURCE_TIER.FULL
  if (isUsableDailyReport(report, 'summary')) return SOURCE_TIER.SUMMARY
  if (isUsableDailyReport(report, 'data-only')) return SOURCE_TIER.DATA_ONLY
  return SOURCE_TIER.NONE
}

/**
 * @param {object} args
 * @param {any} args.report
 * @param {object} args.ctx
 * @param {string} args.sourceTier
 * @param {string[]} [args.disclaimers]
 * @returns {object}
 */
function buildRenderContext({ report, ctx = {}, sourceTier, disclaimers = [] }) {
  const reportKey = reportDateKeyOf(report)
  const todayKey = normalizeDateKey(ctx.todayDateKey)
  const requestedKey = normalizeDateKey(ctx.dateKey) || todayKey

  const holdingsKey = normalizeDateKey(ctx.holdingsDateKey) || todayKey
  const holdingsTier = ctx.holdings
    ? ctx.holdingsSnapshotTier || SNAPSHOT_TIER.CURRENT
    : SNAPSHOT_TIER.NONE

  const morningKey = normalizeDateKey(ctx.morningNoteDateKey) || todayKey
  const morningTier = ctx.morningNote
    ? ctx.morningNoteSnapshotTier || SNAPSHOT_TIER.CURRENT
    : SNAPSHOT_TIER.NONE

  return {
    report,
    reportDateKey: reportKey,
    requestedDateKey: requestedKey,
    todayDateKey: todayKey,
    sourceTier,
    portfolioId: typeof ctx.portfolioId === 'string' ? ctx.portfolioId : '',
    portfolioName: typeof ctx.portfolioName === 'string' ? ctx.portfolioName : '',
    holdings: ctx.holdings || null,
    holdingsDateKey: holdingsKey,
    holdingsSnapshotTier: holdingsTier,
    morningNote: ctx.morningNote || null,
    morningNoteDateKey: morningKey,
    morningNoteSnapshotTier: morningTier,
    totalVal: typeof ctx.totalVal === 'number' ? ctx.totalVal : null,
    viewMode: typeof ctx.viewMode === 'string' ? ctx.viewMode : 'default',
    analysisHistory: Array.isArray(ctx.analysisHistory) ? ctx.analysisHistory : null,
    holdingsPriceIndex: ctx.holdingsPriceIndex || null,
    disclaimers: Array.isArray(disclaimers) ? disclaimers.slice() : [],
  }
}

/**
 * @param {any} ctx
 * @returns {object}
 */
function selectToday(ctx) {
  // Reuse runtime selection for the actual report choice — it already
  // handles in-flight pending/running anchor + history fallback.
  const resolved = resolveRuntimeDailyReport({
    dailyReport: ctx.dailyReport ?? null,
    history: Array.isArray(ctx.history) ? ctx.history : [],
    normalizeDailyReportEntry: ctx.normalizeDailyReportEntry,
    excludeDiagnostic: ctx.excludeDiagnostic !== false,
  })
  // 2026-06-03 W2 R2 (Codex PR #334 review §A2 NEW bug): the legacy
  // runtime resolver does NOT enforce that an in-flight pending/running
  // report's date matches `todayDateKey`. A stale pending cache for an
  // older date would otherwise leak as today's in-flight tier. W2 says
  // `allowInFlightToday` only fires when the date matches; demote
  // mismatched in-flight to the next usable history entry.
  let report = resolved
  const todayKey = normalizeDateKey(ctx.todayDateKey)
  if (report && isInFlight(report) && todayKey) {
    const resolvedDateKey = reportDateKeyOf(report)
    if (resolvedDateKey !== todayKey) {
      report = selectLatestDailyReport({
        dailyReport: null,
        history: [ctx.dailyReport, ...(Array.isArray(ctx.history) ? ctx.history : [])],
        requiredLevel: 'data-only',
        excludeDiagnostic: ctx.excludeDiagnostic !== false,
      })
    }
  }
  const sourceTier = tierOf(report)
  const isPrintable = isFullUsableDailyReport(report) && stagePolicyAllowsReady(report)
  const renderContext = buildRenderContext({ report, ctx, sourceTier })
  return {
    report,
    renderContext,
    sourceTier,
    diagnostics: report
      ? []
      : [{ code: 'no-usable-report', message: 'No usable daily report for today.' }],
    isPrintable,
    isExportable: false, // 'today' intent never owns export gate; use 'export-pdf'
    exportBlockReason: null,
    disclaimers: renderContext.disclaimers,
  }
}

/**
 * @param {any} ctx
 * @returns {object}
 */
function selectArchivePreview(ctx) {
  const requestedKey = normalizeDateKey(ctx.dateKey)
  const todayKey = normalizeDateKey(ctx.todayDateKey)
  if (!requestedKey) {
    return buildEmptyResult({
      ctx,
      diagnostics: [
        { code: 'archive-preview-missing-date', message: 'archive-preview requires dateKey.' },
      ],
    })
  }
  const candidates = [ctx.dailyReport, ...(Array.isArray(ctx.history) ? ctx.history : [])]
  // 2026-06-03 W2 R2 (Codex PR #334 review §B5 NEW bug): clamp the
  // caller's `requiredLevel` to the explicit allow-list. `'any'` would
  // let in-flight pending/running archive reports through, which the
  // W2 decision doc rules out for UI surfaces. Unknown levels default
  // to `data-only` so the caller still gets a non-UNUSABLE archive.
  const allowedLevels = new Set(['data-only', 'summary', 'full'])
  const requiredLevel = allowedLevels.has(ctx.requiredLevel) ? ctx.requiredLevel : 'data-only'
  const report = selectLatestDailyReport({
    dailyReport: null,
    history: candidates,
    preferredDate: requestedKey,
    requiredLevel,
    excludeDiagnostic: ctx.excludeDiagnostic !== false,
  })
  const sourceTier = tierOf(report)
  const isPrintable = isFullUsableDailyReport(report) && stagePolicyAllowsReady(report)
  const disclaimers = []
  if (report && requestedKey && todayKey && requestedKey !== todayKey) {
    disclaimers.push({
      code: 'archive-context-current-only',
      message: '本檔顯示的持倉與盤前筆記仍是當前快照，並非報告日當天的歷史。',
    })
  }
  const renderContext = buildRenderContext({ report, ctx, sourceTier, disclaimers })
  return {
    report,
    renderContext,
    sourceTier,
    diagnostics: report
      ? []
      : [{ code: 'archive-preview-not-found', message: 'No report matched the requested date.' }],
    isPrintable,
    isExportable: false, // archive preview doesn't carry export semantics; ask 'export-pdf'
    exportBlockReason: null,
    disclaimers: renderContext.disclaimers,
  }
}

/**
 * @param {any} ctx
 * @returns {object}
 */
function selectExportPdf(ctx) {
  const requestedKey = normalizeDateKey(ctx.dateKey)
  const todayKey = normalizeDateKey(ctx.todayDateKey)
  // 2026-06-09 dogfood follow-up to PR #412:
  // Cross-date archive PDF exports must surface for SUMMARY-tier archives
  // too. The previous `requiredLevel: 'full'` filter silently dropped any
  // past-day report that did not reach FULL tier, so 3 of 6 selectable
  // archive dates on jcv-dev 2026-06-09 had no candidate report — the
  // panel-level gate could never flip canExportDailyPdf because there was
  // nothing exportable to gate. Allow SUMMARY+ for past-archive lookups;
  // today's runtime path (`else` branch) still resolves the canonical
  // runtime report and is governed by the panel-level FULL/SUMMARY gate.
  const isPastArchiveExport = Boolean(requestedKey && todayKey && requestedKey !== todayKey)
  let report = null
  if (requestedKey) {
    const candidates = [ctx.dailyReport, ...(Array.isArray(ctx.history) ? ctx.history : [])]
    report = selectLatestDailyReport({
      dailyReport: null,
      history: candidates,
      preferredDate: requestedKey,
      requiredLevel: isPastArchiveExport ? 'summary' : 'full',
      excludeDiagnostic: ctx.excludeDiagnostic !== false,
    })
  } else {
    report = resolveRuntimeDailyReport({
      dailyReport: ctx.dailyReport ?? null,
      history: Array.isArray(ctx.history) ? ctx.history : [],
      normalizeDailyReportEntry: ctx.normalizeDailyReportEntry,
      excludeDiagnostic: ctx.excludeDiagnostic !== false,
    })
  }
  const sourceTier = tierOf(report)
  // 2026-06-09 dogfood follow-up to PR #412 (panel gate already relaxed
  // for SUMMARY tier + past-archive stage). The surface selector parallels
  // that policy: accept SUMMARY for past archives, keep FULL + t1 for
  // today's report. Today's runtime path still routes through the FULL
  // gate so live-in-progress reports never surface a half-finished PDF.
  const reportPrintableForPastArchive = isPastArchiveExport && isExportableDailyReport(report)
  const reportPrintableForFixed =
    isFixedFormatDailyReport(report) &&
    isExportableDailyReport(report) &&
    stagePolicyAllowsReady(report)
  const isPrintable =
    reportPrintableForFixed ||
    (isFullUsableDailyReport(report) && stagePolicyAllowsReady(report)) ||
    reportPrintableForPastArchive
  const reportKey = reportDateKeyOf(report)
  const renderContext = buildRenderContext({ report, ctx, sourceTier })

  // 2026-06-09 dogfood fix · user-reported blocker:
  // The Cluster C Stage 1 "archive-context-not-synced" hard block (which
  // forced isExportable = false whenever a past-date archive was viewed
  // and either holdings or morning-note context was still 'current')
  // prevented users from exporting any historical 收盤分析 — even after
  // the late-night analysis had completed and they wanted to print it
  // tomorrow. The PDF template (daily-report-print.html) already
  // serializes the report's own holdings / morning-note snapshot, so
  // exporting a cross-date archive does NOT mix today's dashboard
  // context into the PDF. Drop the hard block; the printable +
  // stage-policy + trust gates still keep unfit reports out.
  //
  // If we later need to surface a "you're exporting yesterday's report
  // while looking at today's dashboard" advisory, do it as a soft
  // warning in the UI, not a hard `isExportable: false`.
  const isExportable = isPrintable
  const exportBlockReason = isPrintable ? null : 'not-printable'
  return {
    report,
    renderContext,
    sourceTier,
    diagnostics: report
      ? []
      : [
          {
            code: 'export-pdf-no-report',
            message: 'No exportable report (need FULL tier + t1-confirmed stage).',
          },
        ],
    isPrintable,
    isExportable,
    exportBlockReason,
    disclaimers: renderContext.disclaimers,
  }
}

/**
 * @param {any} ctx
 * @returns {object}
 */
function selectDashboardHeadline(ctx) {
  const candidates = [ctx.dailyReport, ...(Array.isArray(ctx.history) ? ctx.history : [])]
  const report = selectLatestDailyReport({
    dailyReport: null,
    history: candidates,
    requiredLevel: 'summary',
    excludeDiagnostic: ctx.excludeDiagnostic !== false,
  })
  const sourceTier = tierOf(report)
  const renderContext = buildRenderContext({ report, ctx, sourceTier })
  return {
    report,
    renderContext,
    sourceTier,
    diagnostics: report
      ? []
      : [
          {
            code: 'dashboard-headline-no-summary',
            message: 'No summary+ tier report for dashboard headline.',
          },
        ],
    isPrintable: isFullUsableDailyReport(report) && stagePolicyAllowsReady(report),
    isExportable: false,
    exportBlockReason: null,
    disclaimers: [],
  }
}

/**
 * @param {any} ctx
 * @returns {object}
 */
function selectPromptTemplate(ctx) {
  // W5 will migrate `promptTemplateCatalog.js`. The intent is defined now
  // so the surface contract is complete; underlying behavior currently
  // mirrors `dashboard-headline` (summary tier, no archive).
  return selectDashboardHeadline(ctx)
}

/**
 * 2026-06-03 W2 R2 (Codex PR #334 review §A5 NEW bug): W2 PDF export
 * contract is FULL + t1-confirmed only. The earlier definition also
 * accepted `t0-preliminary`, which contradicted the writer's
 * `stagePolicyAllowsReady` (writer rejects t0 at
 * `src/lib/dailyPrintPayload.js:188-190`). Selector now mirrors writer.
 * The legacy `t0-preliminary` partial UI path is still gated by
 * Panel's `analysisStage` check + `dailyRitual.state !== 'waiting'`
 * elsewhere; this function is only the printability primitive.
 * @param {any} report
 * @returns {boolean}
 */
function stagePolicyAllowsReady(report) {
  return analysisStageOf(report) === 't1-confirmed'
}

/**
 * @param {{ ctx: any, diagnostics?: any[] }} args
 * @returns {object}
 */
function buildEmptyResult({ ctx, diagnostics = [] }) {
  const renderContext = buildRenderContext({ report: null, ctx, sourceTier: SOURCE_TIER.NONE })
  return {
    report: null,
    renderContext,
    sourceTier: SOURCE_TIER.NONE,
    diagnostics,
    isPrintable: false,
    isExportable: false,
    exportBlockReason: null,
    disclaimers: [],
  }
}

/**
 * Surface-aware daily report selection.
 *
 * @param {string} intent
 * @param {object} ctx
 * @returns {{
 *   report: any,
 *   renderContext: object,
 *   sourceTier: string,
 *   diagnostics: Array<{code: string, message: string}>,
 *   isPrintable: boolean,
 *   isExportable: boolean,
 *   exportBlockReason: string | null,
 *   disclaimers: Array<{code: string, message: string}>,
 * }}
 */
export function selectDailyReportForSurface(intent, ctx = {}) {
  if (!KNOWN_INTENTS.has(intent)) {
    return buildEmptyResult({
      ctx,
      diagnostics: [{ code: 'unknown-intent', message: `Unknown intent: ${String(intent)}` }],
    })
  }
  switch (intent) {
    case DAILY_SURFACE_INTENT.TODAY:
      return selectToday(ctx)
    case DAILY_SURFACE_INTENT.ARCHIVE_PREVIEW:
      return selectArchivePreview(ctx)
    case DAILY_SURFACE_INTENT.EXPORT_PDF:
      return selectExportPdf(ctx)
    case DAILY_SURFACE_INTENT.DASHBOARD_HEADLINE:
      return selectDashboardHeadline(ctx)
    case DAILY_SURFACE_INTENT.PROMPT_TEMPLATE:
      return selectPromptTemplate(ctx)
    default:
      // unreachable
      return buildEmptyResult({ ctx })
  }
}
