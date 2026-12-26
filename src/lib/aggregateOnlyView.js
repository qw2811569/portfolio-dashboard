// @ts-check
import { containsInsiderActionCue } from './accuracyGateUi.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { isFixedMarketNote } from './fixedMarketNote.js'
import { filterActiveTradeLog } from './tradeUndo.js'

export const AGGREGATE_ONLY_REPORT_REDACTED_COPY =
  '這個組合只看合計。這份分析會寫到個股，所以不列。'

/**
 * What an aggregate-only page may receive. Numbers and flags cannot name a stock, so they always
 * pass; text and lists pass only when listed here. A field added later is dropped until someone
 * decides it is safe: listing what to hide missed a new code list twice.
 * The row lists below feed counts only; the panels never print them in this mode.
 */
const REPORT_KEPT_FIELDS = new Set([
  'id',
  'date',
  'time',
  'displayDate',
  'marketDate',
  'tradingDate',
  'tradeDate',
  'dataDate',
  'asOfDate',
  'createdAt',
  'generatedAt',
  'reportFormat',
  'analysisStage',
  'analysisStageLabel',
  'analysisStatus',
  'dataStage',
  'rerunReason',
  'coverageStatus',
  'freshness',
  'confidence',
  'aiError',
  'aiInsight',
  'insight',
  'aggregateStats',
  'changes',
  'anomalies',
  'eventCorrelations',
  'stockBreakdownRows',
  'stockSignalMeta',
  'finmindConfirmation',
  'ritualMode',
  'accuracyDebriefAudit',
  'analysisTrace',
  'marketContext',
  'marketSnapshot',
  'todaySnapshot',
  'weeklyHitRateBreakdown',
  'weeklyAccountability',
])

const MORNING_NOTE_KEPT_FIELDS = new Set([
  'id',
  'date',
  'dataDate',
  'generatedAt',
  'resolvedTradingDay',
  'loadAvailability',
  'staleStatus',
  'status',
  'sections',
])

/** @param {Record<string, any>} source @param {Set<string>} kept */
function keepListedFields(source, kept) {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([key, value]) =>
        value == null || typeof value === 'number' || typeof value === 'boolean' || kept.has(key)
    )
  )
}

/**
 * Redact a non-fixed-format (AI/legacy) daily report for aggregate-only portfolios.
 * Fixed-format closing reports stay untouched because they already enforce aggregate-only output.
 * Keeps only `REPORT_KEPT_FIELDS` and stamps `aggregateOnlyRedacted: true` so the UI
 * renders an explicit aggregate-only notice instead of "missing data" or "not analyzed".
 *
 * @param {any} report
 * @returns {any}
 */
export function redactReportForAggregateOnly(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report
  if (isFixedFormatDailyReport(report)) return report
  const next = {
    ...keepListedFields(report, REPORT_KEPT_FIELDS),
    aggregateOnlyRedacted: true,
    insiderActionCue:
      report.insiderActionCue === true || containsInsiderActionCue(report.aiInsight),
  }
  // Keep the AI text slots filled: an empty one reads as "this day was never analysed".
  for (const field of ['aiInsight', 'insight']) {
    if (typeof report[field] === 'string' && report[field].trim()) {
      next[field] = AGGREGATE_ONLY_REPORT_REDACTED_COPY
    }
  }
  // Titles name the stock; the review card already says how many are waiting.
  next.needsReview = []
  next.eventAssessments = []
  next.tomorrowActionCard = null
  next.brainAudit = null
  if (report.aggregateStats && typeof report.aggregateStats === 'object') {
    next.aggregateStats = { ...report.aggregateStats, summary: '', netEffectText: '', headline: '' }
  }
  return next
}

/**
 * Redact a non-fixed-format (legacy) morning note for aggregate-only portfolios.
 * Fixed-format morning notes stay untouched.
 *
 * @param {any} note
 * @returns {any}
 */
export function redactMorningNoteForAggregateOnly(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return note
  if (isFixedMarketNote(note)) return note

  return {
    ...keepListedFields(note, MORNING_NOTE_KEPT_FIELDS),
    aggregateOnlyRedacted: true,
    headline: '',
    summary: '',
    lead: '',
    focusPoints: [],
  }
}

/**
 * @param {any} entry
 * @returns {{ code: string, name: string } | null}
 */
function toIdentityRecord(entry) {
  if (typeof entry === 'string') {
    const code = entry.trim()
    return code ? { code, name: '' } : null
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const code = String(entry.code || entry.stockCode || entry.ticker || '').trim()
  const name = String(entry.name || entry.companyName || '').trim()
  if (!code && !name) return null
  return { code, name }
}

/**
 * Collect deduplicated stock identities (codes and names) across holdings, holdingCodes,
 * watchlist, tradeLog (including nested trades/items), and any optional extra rows.
 *
 * @param {{
 *   holdings?: any[],
 *   holdingCodes?: any[],
 *   watchlist?: any[],
 *   tradeLog?: any[],
 *   extra?: any[],
 * }} [sources]
 * @returns {Array<{ code: string, name: string }>}
 */
export function collectPortfolioStockIdentities({
  holdings = [],
  holdingCodes = [],
  watchlist = [],
  tradeLog = [],
  extra = [],
} = {}) {
  /** @type {Array<{ code: string, name: string }>} */
  const result = []
  const seen = new Set()

  const add = (entry) => {
    const record = toIdentityRecord(entry)
    if (!record) return
    const key = `${record.code.toUpperCase()}::${record.name}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(record)
  }

  for (const list of [holdings, holdingCodes, watchlist, extra]) {
    if (!Array.isArray(list)) continue
    for (const item of list) add(item)
  }

  if (Array.isArray(tradeLog)) {
    for (const entry of filterActiveTradeLog(tradeLog)) {
      add(entry)
      if (Array.isArray(entry?.trades)) {
        for (const trade of entry.trades) add(trade)
      }
      if (Array.isArray(entry?.items)) {
        for (const item of entry.items) add(item)
      }
    }
  }

  return result
}
