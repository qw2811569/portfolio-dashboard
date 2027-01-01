// @ts-check
import { toNullableNumber } from './numericUtils.js'
import { readReportTodayPnl } from './dailyPnlAggregate.js'

const DASH = '—'
const EMPTY_MARKET_SNAPSHOT = Object.freeze({
  taiexValue: DASH,
  taiexPct: DASH,
  foreignNetBuy: DASH,
  foreignNetBuyChange: '',
  portfolioFloat: DASH,
  portfolioFloatPct: DASH,
  portfolioFloatCoverageNote: '',
  portfolioFloatIsIntraday: false,
  anomalyCount: DASH,
  anomalySummary: '',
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

/**
 * @param {Array<unknown>} values
 * @returns {unknown}
 */
function firstPresent(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value
  }
  return DASH
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeText(value) {
  return String(value || '').trim()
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
 * @param {Record<string, any>} report
 * @returns {Record<string, any>}
 */
function resolveSnapshotSource(report) {
  return asRecord(
    report.marketSnapshot ||
      report.snapshot ||
      report.todaySnapshot ||
      report.market ||
      report.marketContext
  )
}

/**
 * @param {Record<string, any>} report
 * @param {Record<string, any>} snapshot
 * @returns {Record<string, any>}
 */
function resolveTaiexSource(report, snapshot) {
  return asRecord(snapshot.taiex || snapshot.taiexIndex || report.taiex || report.taiexIndex)
}

/**
 * @param {Record<string, any>} report
 * @param {Record<string, any>} snapshot
 * @returns {string}
 */
function resolveAnomalySummary(report, snapshot) {
  const explicit = normalizeText(snapshot.anomalySummary || report.anomalySummary)
  if (explicit) return explicit

  if (!Array.isArray(report.anomalies)) return ''
  return report.anomalies
    .map((item) => {
      const anomaly = asRecord(item)
      return normalizeText(anomaly.name || anomaly.stockName || anomaly.code || anomaly.stockCode)
    })
    .filter(Boolean)
    .slice(0, 2)
    .join(' / ')
}

/**
 * @param {unknown} dailyReport
 * @param {{ portfolioFloat?: unknown, portfolioFloatPct?: unknown, portfolioFloatIsIntraday?: boolean }} [options]
 * @returns {{ taiexValue: unknown, taiexPct: unknown, foreignNetBuy: unknown, foreignNetBuyChange: unknown, portfolioFloat: unknown, portfolioFloatPct: unknown, portfolioFloatCoverageNote: string, portfolioFloatIsIntraday: boolean, anomalyCount: unknown, anomalySummary: string }}
 */
export function buildDailyPartialMarketSnapshot(
  dailyReport,
  { portfolioFloat = null, portfolioFloatPct = null, portfolioFloatIsIntraday = false } = {}
) {
  const report = asRecord(dailyReport)
  if (!Object.keys(report).length) return { ...EMPTY_MARKET_SNAPSHOT }

  const snapshot = resolveSnapshotSource(report)
  const taiex = resolveTaiexSource(report, snapshot)
  const directFloat = firstPresent(
    snapshot.portfolioFloat,
    snapshot.portfolioTodayPnl,
    portfolioFloat
  )
  const reportTodayPnl = readReportTodayPnl(report)
  const usesReportFloat = directFloat === DASH
  const resolvedPortfolioFloat = usesReportFloat
    ? reportTodayPnl.totalTodayPnl != null
      ? reportTodayPnl.totalTodayPnl
      : DASH
    : directFloat
  const resolvedPortfolioFloatPct =
    usesReportFloat && reportTodayPnl.isUnavailable
      ? firstPresent(snapshot.portfolioFloatPct, snapshot.portfolioTodayPnlPct, portfolioFloatPct)
      : firstPresent(
          snapshot.portfolioFloatPct,
          snapshot.portfolioTodayPnlPct,
          portfolioFloatPct,
          report.totalTodayPnlPct,
          report.todayTotalPnlPct,
          report.todayRetPct
        )
  const portfolioFloatCoverageNote = usesReportFloat ? reportTodayPnl.coverageNote : ''

  return {
    taiexValue: firstPresent(
      snapshot.taiexValue,
      snapshot.taiexClose,
      snapshot.taiexPrice,
      snapshot.indexValue,
      taiex.value,
      taiex.price,
      taiex.close,
      report.taiexValue
    ),
    taiexPct: firstPresent(
      snapshot.taiexPct,
      snapshot.taiexChangePct,
      snapshot.indexPct,
      taiex.pct,
      taiex.changePct,
      taiex.percent,
      report.taiexPct
    ),
    foreignNetBuy: firstPresent(
      snapshot.foreignNetBuy,
      snapshot.foreignNet,
      snapshot.foreignInvestorNetBuy,
      snapshot.foreign,
      report.foreignNetBuy,
      report.foreignNet
    ),
    foreignNetBuyChange: normalizeText(
      snapshot.foreignNetBuyChange ||
        snapshot.foreignChange ||
        snapshot.foreignNetBuyDescription ||
        report.foreignNetBuyChange
    ),
    portfolioFloat: resolvedPortfolioFloat,
    portfolioFloatPct: resolvedPortfolioFloatPct,
    portfolioFloatCoverageNote,
    portfolioFloatIsIntraday: Boolean(
      portfolioFloatIsIntraday &&
      snapshot.portfolioFloat == null &&
      snapshot.portfolioTodayPnl == null &&
      portfolioFloat != null &&
      reportTodayPnl.totalTodayPnl == null
    ),
    anomalyCount: firstPresent(
      snapshot.anomalyCount,
      report.anomalyCount,
      Array.isArray(report.anomalies) ? report.anomalies.length : null
    ),
    anomalySummary: resolveAnomalySummary(report, snapshot),
  }
}

/**
 * @param {Record<string, any>} report
 * @returns {Array<unknown>}
 */
function pickPreviewSource(report) {
  if (Array.isArray(report.previewEvents)) return report.previewEvents
  if (Array.isArray(report.eventCorrelations)) return report.eventCorrelations
  if (Array.isArray(report.anomalies)) return report.anomalies
  return []
}

/**
 * @param {unknown} item
 * @param {number} index
 * @returns {{ tag: string, body: string, weight: '高' | '中' | '低', ord: number } | null}
 */
function normalizePreviewEvent(item, index) {
  const record = asRecord(item)
  const tag =
    normalizeText(record.tag || record.category || record.type || record.kind || record.title) ||
    '事件'
  const codeName = [record.code, record.name].map(normalizeText).filter(Boolean).join(' ')
  const body =
    normalizeText(record.body || record.summary || record.reason || record.description) ||
    codeName ||
    normalizeText(record.title)

  if (!body) return null

  return {
    tag,
    body: codeName && body !== codeName ? `${codeName} · ${body}` : body,
    weight: normalizeWeight(record.weight || record.priority || record.severity || record.impact),
    ord: toNullableNumber(record.ord) ?? index + 1,
  }
}

/**
 * @param {unknown} dailyReport
 * @returns {Array<{ tag: string, body: string, weight: '高' | '中' | '低', ord: number }>}
 */
export function resolveDailyPartialPreviewEvents(dailyReport) {
  const report = asRecord(dailyReport)
  return pickPreviewSource(report)
    .map((item, index) => normalizePreviewEvent(item, index))
    .filter(Boolean)
    .slice(0, 5)
}
