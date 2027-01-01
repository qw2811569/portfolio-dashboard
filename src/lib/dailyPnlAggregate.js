// @ts-check
import { isCashHolding } from './dayValuation.js'
import { parseFormattedNumber, parseNonNegativeCount } from './numericUtils.js'

const MISSING_QUOTE_NOTE_SUFFIX = '檔今日無報價，未計入'
const UNKNOWN_COVERAGE_NOTE = '沒存幾檔沒報價'

/**
 * Tri-state aggregate for today's holding P&L rows.
 *
 * - priced rows, including a genuine 0, are summed (supports comma-formatted numbers like "1,080");
 * - missing rows are counted and excluded from the subtotal;
 * - cash holdings are skipped (they do not have market quotes);
 * - an all-missing non-empty set returns null, never a fabricated 0;
 * - an empty set keeps the ordinary empty aggregate at 0.
 *
 * @param {unknown} changes
 * @param {{ treatLegacyUnquotedZeroAsMissing?: boolean }} [options]
 * @returns {{
 *   totalTodayPnl: number | null,
 *   pricedTodayPnlCount: number,
 *   missingTodayPnlCount: number,
 * }}
 */
export function summarizeTodayPnlCoverage(
  changes = [],
  { treatLegacyUnquotedZeroAsMissing = false } = {}
) {
  const rows = Array.isArray(changes) ? changes : []
  let subtotal = 0
  let pricedTodayPnlCount = 0
  let missingTodayPnlCount = 0

  for (const change of rows) {
    if (isCashHolding(change)) continue
    let todayPnl = parseFormattedNumber(change?.todayPnl)
    if (
      treatLegacyUnquotedZeroAsMissing &&
      todayPnl === 0 &&
      change &&
      typeof change === 'object' &&
      'change' in change &&
      'changePct' in change &&
      parseFormattedNumber(change.change) == null &&
      parseFormattedNumber(change.changePct) == null
    ) {
      todayPnl = null
    }
    if (todayPnl == null) {
      missingTodayPnlCount += 1
      continue
    }
    subtotal += todayPnl
    pricedTodayPnlCount += 1
  }

  return {
    totalTodayPnl: pricedTodayPnlCount > 0 ? subtotal : missingTodayPnlCount > 0 ? null : 0,
    pricedTodayPnlCount,
    missingTodayPnlCount,
  }
}

/**
 * Read-only single authority for a stored daily report's today P&L and quote coverage.
 *
 * 1. If both `pricedTodayPnlCount` and `missingTodayPnlCount` are readable non-negative counts,
 *    use them verbatim.
 * 2. Otherwise, if `report.changes` is non-empty, recount coverage via `summarizeTodayPnlCoverage`
 *    while keeping the stored total untouched (never re-summed). If all rows lack quotes, return
 *    `isUnavailable: true` and `totalTodayPnl: null` regardless of what the stored total holds.
 * 3. If counts are unreadable and `report.changes` is absent or empty, return `coverageUnknown: true`
 *    with `coverageNote: '沒存幾檔沒報價'` when a stored total is readable.
 *
 * Never mutates `report`.
 *
 * @param {unknown} report
 * @param {{ fallbackTotal?: unknown }} [options]
 * @returns {{
 *   totalTodayPnl: number | null,
 *   pricedTodayPnlCount: number | null,
 *   missingTodayPnlCount: number | null,
 *   isUnavailable: boolean,
 *   coverageUnknown: boolean,
 *   coverageNote: string,
 *   coverageSuffix: string,
 * }}
 */
export function readReportTodayPnl(report, { fallbackTotal } = {}) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return {
      totalTodayPnl: null,
      pricedTodayPnlCount: null,
      missingTodayPnlCount: null,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '',
      coverageSuffix: '',
    }
  }

  const rec = /** @type {Record<string, any>} */ (report)
  const storedTotal =
    parseFormattedNumber(rec.totalTodayPnl) ??
    parseFormattedNumber(rec.todayTotalPnl) ??
    parseFormattedNumber(fallbackTotal)
  const storedPriced = parseNonNegativeCount(rec.pricedTodayPnlCount)
  const storedMissing = parseNonNegativeCount(rec.missingTodayPnlCount)

  /** @type {number | null} */
  let pricedTodayPnlCount = null
  /** @type {number | null} */
  let missingTodayPnlCount = null
  let coverageUnknown = false

  if (storedPriced != null && storedMissing != null) {
    pricedTodayPnlCount = storedPriced
    missingTodayPnlCount = storedMissing
  } else if (Array.isArray(rec.changes) && rec.changes.length > 0) {
    const recounted = summarizeTodayPnlCoverage(rec.changes, {
      treatLegacyUnquotedZeroAsMissing: true,
    })
    pricedTodayPnlCount = recounted.pricedTodayPnlCount
    missingTodayPnlCount = recounted.missingTodayPnlCount
  } else {
    coverageUnknown = true
  }

  const isUnavailable =
    !coverageUnknown && pricedTodayPnlCount === 0 && (missingTodayPnlCount ?? 0) > 0
  const totalTodayPnl = isUnavailable ? null : storedTotal

  let coverageNote = ''
  if (isUnavailable || (!coverageUnknown && (missingTodayPnlCount ?? 0) > 0)) {
    coverageNote = `${missingTodayPnlCount} ${MISSING_QUOTE_NOTE_SUFFIX}`
  } else if (coverageUnknown && totalTodayPnl != null) {
    coverageNote = UNKNOWN_COVERAGE_NOTE
  }

  return {
    totalTodayPnl,
    pricedTodayPnlCount,
    missingTodayPnlCount,
    isUnavailable,
    coverageUnknown,
    coverageNote,
    coverageSuffix: coverageNote ? `（${coverageNote}）` : '',
  }
}
