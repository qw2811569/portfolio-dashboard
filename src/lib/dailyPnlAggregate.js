// @ts-check
import { calculateHoldingDayPnl, isCashHolding } from './dayValuation.js'
import { parseFormattedNumber, parseNonNegativeCount, roundDecimal } from './numericUtils.js'

const MISSING_QUOTE_NOTE_SUFFIX = '檔今日無報價，未計入'
const UNKNOWN_COVERAGE_NOTE = '沒存幾檔沒報價'

/**
 * Canonical holding code normalization (`trim().toUpperCase()`).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeHoldingCode(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
}

/**
 * Pair every holding row 1-to-1 with its daily-change row in two passes per code:
 *   1. Match every holding whose `(code, qty)` exactly matches an unused change row.
 *   2. Match remaining holdings for that code in order against remaining unused change rows.
 *
 * Resolving all exact-qty matches before FIFO fallback guarantees an earlier holding never steals
 * a later holding's exact-qty change row. Order-independence is guaranteed ONLY for holdings that
 * match by exact `(code, qty)`; remaining holdings without an exact qty match are paired in
 * holding order (FIFO).
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @param {Array<Record<string, any>> | null | undefined} changes
 * @returns {{
 *   paired: Array<{ holding: Record<string, any>, change: Record<string, any> | null }>,
 *   unmatchedChanges: Array<Record<string, any>>,
 * }}
 */
export function pairDailyChanges(holdings, changes) {
  const safeHoldings = Array.isArray(holdings) ? holdings : []
  const safeChanges = Array.isArray(changes) ? changes : []
  /** @type {Array<Record<string, any> | null>} */
  const matched = new Array(safeHoldings.length).fill(null)
  const usedChangeIdx = new Set()

  /** @type {Map<string, number[]>} */
  const changeIndicesByCode = new Map()
  for (let ci = 0; ci < safeChanges.length; ci += 1) {
    const code = normalizeHoldingCode(safeChanges[ci]?.code)
    if (!code) continue
    const list = changeIndicesByCode.get(code) || []
    list.push(ci)
    changeIndicesByCode.set(code, list)
  }

  // Pass 1: match all exact (code, qty) pairs first across every holding
  for (let hi = 0; hi < safeHoldings.length; hi += 1) {
    const holding = safeHoldings[hi]
    const code = normalizeHoldingCode(holding?.code)
    if (!code) continue
    const holdingQty = parseFormattedNumber(holding?.qty)
    if (holdingQty == null) continue
    const candidates = changeIndicesByCode.get(code)
    if (!candidates) continue
    const matchCi = candidates.find(
      (ci) => !usedChangeIdx.has(ci) && parseFormattedNumber(safeChanges[ci]?.qty) === holdingQty
    )
    if (matchCi !== undefined) {
      matched[hi] = safeChanges[matchCi]
      usedChangeIdx.add(matchCi)
    }
  }

  // Pass 2: pair remaining holdings in order against unused change rows of the same code
  for (let hi = 0; hi < safeHoldings.length; hi += 1) {
    if (matched[hi] != null) continue
    const code = normalizeHoldingCode(safeHoldings[hi]?.code)
    if (!code) continue
    const candidates = changeIndicesByCode.get(code)
    if (!candidates) continue
    const matchCi = candidates.find((ci) => !usedChangeIdx.has(ci))
    if (matchCi !== undefined) {
      matched[hi] = safeChanges[matchCi]
      usedChangeIdx.add(matchCi)
    }
  }

  return {
    paired: safeHoldings.map((holding, hi) => ({ holding, change: matched[hi] })),
    unmatchedChanges: safeChanges.filter((_, ci) => !usedChangeIdx.has(ci)),
  }
}

/**
 * Canonical today P&L value reader shared across glance, print, dossier, and UI surfaces.
 * Accepts plain numbers and comma/fullwidth-formatted numeric strings (e.g. `"1,080"`),
 * and rejects booleans, dashes, empty strings, and non-finite inputs as `null`.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseTodayPnl(value) {
  return parseFormattedNumber(value)
}

/**
 * Return true when a legacy daily-report change row stores `todayPnl: 0` while both
 * `change` and `changePct` keys exist and are unreadable (unquoted fake-zero).
 *
 * Cash holdings and rows lacking either `change` or `changePct` are left alone, and
 * genuine flat rows (`change: 0, changePct: 0, todayPnl: 0`) remain priced.
 *
 * @param {unknown} change
 * @returns {boolean}
 */
function isLegacyUnquotedZeroChangeRow(change) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return false
  if (isCashHolding(change)) return false
  const rec = /** @type {Record<string, unknown>} */ (change)
  if (!('change' in rec) || !('changePct' in rec)) return false
  return (
    parseFormattedNumber(rec.change) == null &&
    parseFormattedNumber(rec.changePct) == null &&
    parseTodayPnl(rec.todayPnl) === 0
  )
}
/**
 * Resolve one daily-change row's unrounded daily P&L for intermediate aggregation.
 *
 * - First confirms the stored `todayPnl` (or caller-supplied `storedTodayPnl`) is readable so
 *   missing/unquoted rows stay `null` and never fabricate 0.
 * - When readable AND the row itself carries finite `change` and `qty`, restores the unrounded
 *   `calculateHoldingDayPnl(change, qty)` so subtotals never accumulate per-row integer rounding
 *   drift.
 * - Falls back to the stored `todayPnl` when raw `change` or `qty` is absent on the row (never
 *   backfills a historical report from current holdings' qty).
 *
 * @param {unknown} row
 * @param {{
 *   treatLegacyUnquotedZeroAsMissing?: boolean,
 *   storedTodayPnl?: unknown,
 * }} [options]
 * @returns {number | null}
 */
export function resolveRowExactTodayPnl(
  row,
  { treatLegacyUnquotedZeroAsMissing = false, storedTodayPnl } = {}
) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return storedTodayPnl !== undefined ? parseTodayPnl(storedTodayPnl) : null
  }
  const rec = /** @type {Record<string, unknown>} */ (row)
  let stored =
    storedTodayPnl !== undefined ? parseTodayPnl(storedTodayPnl) : parseTodayPnl(rec.todayPnl)
  if (treatLegacyUnquotedZeroAsMissing && isLegacyUnquotedZeroChangeRow(rec)) {
    stored = null
  }
  if (stored == null) return null
  const rawChange = parseFormattedNumber(rec.change)
  const rawQty = parseFormattedNumber(rec.qty)
  if (rawChange != null && rawQty != null) {
    return calculateHoldingDayPnl(rawChange, rawQty)
  }
  return stored
}

/**
 * Single shared aggregation helper for unrounded today P&L values.
 * Sums every finite value without intermediate rounding and rounds once at the end.
 *
 * @param {Iterable<number | null | undefined>} values
 * @returns {{ total: number | null, count: number }}
 */
export function sumExactTodayPnl(values) {
  let subtotal = 0
  let count = 0
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    subtotal += value
    count += 1
  }
  return {
    total: count > 0 ? roundDecimal(subtotal, 0) : null,
    count,
  }
}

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
  /** @type {number[]} */
  const exactValues = []
  let missingTodayPnlCount = 0

  for (const change of rows) {
    if (isCashHolding(change)) continue
    const exactTodayPnl = resolveRowExactTodayPnl(change, {
      treatLegacyUnquotedZeroAsMissing,
    })
    if (exactTodayPnl == null) {
      missingTodayPnlCount += 1
      continue
    }
    exactValues.push(exactTodayPnl)
  }

  const { total, count: pricedTodayPnlCount } = sumExactTodayPnl(exactValues)
  return {
    totalTodayPnl: pricedTodayPnlCount > 0 ? total : missingTodayPnlCount > 0 ? null : 0,
    pricedTodayPnlCount,
    missingTodayPnlCount,
  }
}

/**
 * Return a read-only display copy of a stored daily report with legacy unquoted fake-zero
 * rows normalized (`todayPnl: null`) and recounted coverage counts filled in.
 *
 * Returns the exact same object reference when both count fields are already readable,
 * when `report.changes` is absent or empty, or when `report` is not a plain object.
 * Never mutates `report` or any row object. Idempotent.
 *
 * @template T
 * @param {T} report
 * @returns {T}
 */
export function withTodayPnlCoverage(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report
  const rec = /** @type {Record<string, any>} */ (report)
  const storedPriced = parseNonNegativeCount(rec.pricedTodayPnlCount)
  const storedMissing = parseNonNegativeCount(rec.missingTodayPnlCount)
  if (storedPriced != null && storedMissing != null) return report
  if (!Array.isArray(rec.changes) || rec.changes.length === 0) return report

  const recounted = summarizeTodayPnlCoverage(rec.changes, {
    treatLegacyUnquotedZeroAsMissing: true,
  })
  let changedAnyRow = false
  const nextChanges = rec.changes.map((row) => {
    if (!isLegacyUnquotedZeroChangeRow(row)) return row
    changedAnyRow = true
    return { ...row, todayPnl: null }
  })

  return /** @type {T} */ ({
    ...rec,
    changes: changedAnyRow ? nextChanges : rec.changes,
    pricedTodayPnlCount: recounted.pricedTodayPnlCount,
    missingTodayPnlCount: recounted.missingTodayPnlCount,
  })
}

/**
 * Read-only single authority for a stored daily report's today P&L and quote coverage.
 *
 * Delegates recounting and legacy fake-zero normalization to `withTodayPnlCoverage(report)`:
 * if both counts are readable, uses them verbatim (keeping the stored total untouched, or
 * returning `isUnavailable: true` and `null` when all rows lack quotes); otherwise marks
 * `coverageUnknown: true` with `'沒存幾檔沒報價'` when a stored total is readable.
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

  const rec = /** @type {Record<string, any>} */ (withTodayPnlCoverage(report))
  const storedTotal =
    parseTodayPnl(rec.totalTodayPnl) ??
    parseTodayPnl(rec.todayTotalPnl) ??
    parseTodayPnl(fallbackTotal)
  const storedPriced = parseNonNegativeCount(rec.pricedTodayPnlCount)
  const storedMissing = parseNonNegativeCount(rec.missingTodayPnlCount)

  const coverageUnknown = storedPriced == null || storedMissing == null
  const pricedTodayPnlCount = coverageUnknown ? null : storedPriced
  const missingTodayPnlCount = coverageUnknown ? null : storedMissing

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

/**
 * Count positive / negative / flat / missing change directions from finite numeric deltas.
 * Unreadable values (null, undefined, blank, '—', booleans, NaN) are never coerced to 0
 * and are counted in `missingCount` instead.
 * When `dedupeByCode` is true, rows sharing the same normalized `code` are collapsed to one
 * stock (preferring a row with a finite delta) so split rows are not double-counted.
 *
 * @template T
 * @param {readonly T[] | null | undefined} items
 * @param {(item: T) => unknown} [readDelta]
 * @param {{ dedupeByCode?: boolean }} [options]
 * @returns {{ upCount: number, downCount: number, flatCount: number, missingCount: number, totalCount: number }}
 */
export function countChangeDirections(
  items,
  readDelta = (item) => /** @type {any} */ (item)?.changePct,
  { dedupeByCode = false } = {}
) {
  const safeItems = Array.isArray(items) ? items : []
  let sourceItems = safeItems
  if (dedupeByCode) {
    /** @type {Map<string, T>} */
    const byKey = new Map()
    let anonIndex = 0
    for (const item of safeItems) {
      const code = normalizeHoldingCode(/** @type {any} */ (item)?.code)
      const key = code || `__anon_${anonIndex++}`
      const existing = byKey.get(key)
      if (!existing || parseFormattedNumber(readDelta(existing)) == null) {
        byKey.set(key, item)
      }
    }
    sourceItems = Array.from(byKey.values())
  }
  let upCount = 0
  let downCount = 0
  let flatCount = 0
  let missingCount = 0
  for (const item of sourceItems) {
    const delta = parseFormattedNumber(readDelta(item))
    if (delta == null) {
      missingCount += 1
    } else if (delta > 0) {
      upCount += 1
    } else if (delta < 0) {
      downCount += 1
    } else {
      flatCount += 1
    }
  }
  return { upCount, downCount, flatCount, missingCount, totalCount: sourceItems.length }
}
