// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import { selectLatestDailyReport } from './dailyReportContract.js'
import { withTodayPnlCoverage } from './dailyPnlAggregate.js'
import { getTaipeiClock } from './datetime.js'
import { buildFreshnessResult } from './freshnessResult.js'
import {
  computeTradingDayLag,
  isTradingDay,
  normalizeTradingDayKey,
  resolveLastTradingDayKey,
} from './market.js'
import { toNullableNumber } from './numericUtils.js'
import {
  findConfirmedSameDayReportForPreliminary,
  normalizeDailyReportEntry as defaultNormalizeDailyReportEntry,
} from './reportUtils.js'

const MAX_ROW_PNL_REPORT_TRADING_DAY_LAG = 1

function normalizeReport(value, normalizeDailyReportEntry) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const normalized = normalizeDailyReportEntry(value)
  return normalized && typeof normalized === 'object' && !Array.isArray(normalized)
    ? normalized
    : null
}

function reportDateKey(report) {
  if (typeof report === 'string') return report.trim().replace(/-/g, '/').slice(0, 10)
  const raw =
    (typeof report?.marketDate === 'string' && report.marketDate) ||
    (typeof report?.displayDate === 'string' && report.displayDate) ||
    (typeof report?.date === 'string' && report.date) ||
    ''
  return raw.trim().replace(/-/g, '/').slice(0, 10)
}

function hasTodayPnlRow(report) {
  return (Array.isArray(report?.changes) ? report.changes : []).some((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    return ['todayPnl', 'dayPnl', 'dailyPnl', 'pnlToday'].some(
      (key) => toNullableNumber(row[key]) != null
    )
  })
}

function resolveRowPnlTradingDayLag(report, referenceDate) {
  const reportTradingDay = normalizeTradingDayKey(reportDateKey(report))
  const latestCompleteTradingDay = resolveLastTradingDayKey(referenceDate)
  if (!reportTradingDay || !latestCompleteTradingDay) return null

  return {
    tradingDay: reportTradingDay.replace(/-/g, '/'),
    lag: computeTradingDayLag(reportTradingDay, latestCompleteTradingDay),
  }
}

/**
 * Last trading day that has closed. A trading day does not count before its own close, so the
 * report of the day before is still the right one in the morning.
 *
 * @param {{ marketDate: string, minutes: number }} [clock]
 * @returns {string} YYYY-MM-DD
 */
export function resolveLastClosedTradingDay(clock = getTaipeiClock()) {
  if (!isTradingDay(clock.marketDate) || clock.minutes >= POST_CLOSE_SYNC_MINUTES) {
    return resolveLastTradingDayKey(clock.marketDate)
  }
  const previous = new Date(`${clock.marketDate}T00:00:00Z`)
  previous.setUTCDate(previous.getUTCDate() - 1)
  return resolveLastTradingDayKey(previous.toISOString().slice(0, 10))
}

/**
 * The day (M/D) of a report that is older than the last closed trading day, else null. Null also
 * when either day is unknown: then nothing can be claimed.
 *
 * @param {any} report
 * @param {string | null | undefined} lastClosedTradingDay
 * @returns {string | null}
 */
export function resolveOutdatedReportDay(report, lastClosedTradingDay) {
  const reportDay = normalizeTradingDayKey(reportDateKey(report))
  const lastDay = normalizeTradingDayKey(lastClosedTradingDay)
  return reportDay && lastDay && reportDay < lastDay ? formatAsOfMonthDay(reportDay) : null
}

export function resolveRuntimeDailyReport({
  dailyReport = null,
  history = [],
  normalizeDailyReportEntry = defaultNormalizeDailyReportEntry,
  excludeDiagnostic = true,
  requireRowTodayPnl = false,
} = {}) {
  const normalize =
    typeof normalizeDailyReportEntry === 'function'
      ? normalizeDailyReportEntry
      : defaultNormalizeDailyReportEntry
  const currentReport = normalizeReport(dailyReport, normalize)
  const historyReports = (Array.isArray(history) ? history : [])
    .map((entry) => normalizeReport(entry, normalize))
    .filter(Boolean)

  const confirmedReport = normalizeReport(
    findConfirmedSameDayReportForPreliminary(currentReport, historyReports),
    normalize
  )
  const candidates = [currentReport, ...historyReports].filter(Boolean)
  if (confirmedReport) candidates.push(confirmedReport)
  const selectableCandidates = requireRowTodayPnl ? candidates.filter(hasTodayPnlRow) : candidates

  // Audit Phase 2B C2 — when today's `currentReport` is in-flight
  // (pending / running) and newer than history, anchor the UI to that
  // date. Previously the runtime data-only filter dropped the
  // in-flight report and silently surfaced yesterday's succeeded
  // report, making "today still running" look like "today already
  // done" (the stale `yesterday succeeded beats today running` mode).
  // Failed today reports remain explicit fall-back to history per
  // existing behavior (a failed run has nothing useful to show).
  const currentDate = reportDateKey(currentReport)
  const currentStatus =
    typeof currentReport?.analysisStatus === 'string' ? currentReport.analysisStatus : ''
  const currentIsInFlight = currentStatus === 'pending' || currentStatus === 'running'
  if (!requireRowTodayPnl && currentDate && currentIsInFlight) {
    const newerThanHistory = historyReports.every((historyReport) => {
      const historyDate = reportDateKey(historyReport)
      return !historyDate || historyDate <= currentDate
    })
    if (newerThanHistory) {
      const scopedToToday = selectLatestDailyReport({
        dailyReport: null,
        history: selectableCandidates,
        preferredDate: currentDate,
        requiredLevel: 'any',
        excludeDiagnostic,
      })
      if (scopedToToday) {
        return normalizeReport(scopedToToday, normalize)
      }
    }
  }

  const selectedReport = selectLatestDailyReport({
    dailyReport: null,
    history: selectableCandidates,
    requiredLevel: 'data-only',
    excludeDiagnostic,
  })
  return normalizeReport(selectedReport, normalize)
}

export function resolveRuntimeDailyReportFreshness({
  dailyReport = null,
  history = [],
  normalizeDailyReportEntry = defaultNormalizeDailyReportEntry,
  excludeDiagnostic = true,
  serverToday = null,
  todayTradingDay = null,
  requireRowTodayPnl = false,
} = {}) {
  const selectedReport = resolveRuntimeDailyReport({
    dailyReport,
    history,
    normalizeDailyReportEntry,
    excludeDiagnostic,
    requireRowTodayPnl,
  })
  const freshnessReferenceDate = reportDateKey(serverToday) || reportDateKey(todayTradingDay)
  // Holdings today-P&L may walk back one trading day when the latest row-level
  // report is temporarily unavailable, but it must never turn an arbitrarily old
  // report into today's data. Weekend/holiday references first resolve to the
  // latest complete trading day, so Saturday -> Friday remains a zero-lag path.
  const selectedReportLag =
    requireRowTodayPnl && selectedReport && freshnessReferenceDate
      ? resolveRowPnlTradingDayLag(selectedReport, freshnessReferenceDate)
      : null
  const hasExcessiveRowPnlLag = Boolean(
    selectedReportLag && selectedReportLag.lag > MAX_ROW_PNL_REPORT_TRADING_DAY_LAG
  )
  const resolvedReport = hasExcessiveRowPnlLag ? null : selectedReport
  const normalizedData =
    requireRowTodayPnl && resolvedReport ? withTodayPnlCoverage(resolvedReport) : resolvedReport

  return buildFreshnessResult({
    data: normalizedData,
    resolvedTradingDay: reportDateKey(resolvedReport),
    serverToday: freshnessReferenceDate,
    source: 'daily-report-runtime',
    emptyReason: resolvedReport ? null : hasExcessiveRowPnlLag ? 'stale-report' : 'no-report',
    staleReportTradingDay: hasExcessiveRowPnlLag ? selectedReportLag?.tradingDay : null,
    staleReportTradingDayLag: hasExcessiveRowPnlLag ? selectedReportLag?.lag : null,
  })
}

/** Shadow selection: an unconfirmed history can never become zero history.
 * Current daily-report legacy state is deliberately not accepted as evidence.
 * Value and helper consume the returned selection and its exclusion reason.
 * @param {any} historyReading @param {any} [options]
 */
export function resolveRuntimeDailyReportOutcome(historyReading, options = {}) {
  const identity = {
    portfolioId: historyReading?.portfolioId ?? null,
    requestId: historyReading?.selected?.requestId ?? historyReading?.requestId ?? null,
    baseRevision: historyReading?.selected?.baseRevision ?? historyReading?.baseRevision ?? null,
    dataVersion: historyReading?.selected?.dataVersion ?? null,
  }
  if (historyReading?.selected?.status !== 'confirmed') {
    return {
      ...identity,
      status: historyReading?.latestAttempt?.status === 'loading' ? 'loading' : 'failed',
      data: null,
      emptyReason: 'history-unconfirmed',
      hasHistory: null,
    }
  }
  const history = historyReading.selected.value
  const freshness = resolveRuntimeDailyReportFreshness({ ...options, dailyReport: null, history })
  const { emptyReason: exclusionReason } = freshness
  const periodMismatch = options.period && options.period !== 'daily'
  const hasHistory = history.length > 0
  return {
    ...identity,
    ...freshness,
    status: 'confirmed',
    hasHistory,
    data: periodMismatch ? null : freshness.data,
    emptyReason: periodMismatch
      ? 'period-mismatch'
      : freshness.data
        ? null
        : hasHistory
          ? exclusionReason === 'stale-report'
            ? 'stale-report'
            : 'no-applicable-history'
          : 'no-history',
    latestAttempt: historyReading.latestAttempt,
  }
}
