// @ts-check

/**
 * Pure aggregators that compress per-stock daily/weekly raw rows into the
 * three metrics the chips page renders:
 *   inst   · 法人 5 日累計買賣超 (張) — institutional net over the last 5 trading days
 *   margin · 融資 5 日變動 (%) — pct change of margin balance vs 5 days ago
 *   big    · 大戶 3 週變動 (pp) — large-holder pct point change vs 3 weeks ago
 *
 * Each fn returns `null` when input is missing / non-numeric so the verdict
 * module can downgrade gracefully.
 */

import { toNullableNumber } from '../../../src/lib/numericUtils.js'
import {
  INSTITUTIONAL_WINDOW_DAYS,
  resolveInstitutionalTradingWindow,
  sumInstitutionalWindowEntries,
} from '../../../src/lib/institutionalUnits.js'

const TRAILING_INST_DAYS = INSTITUTIONAL_WINDOW_DAYS
const TRAILING_MARGIN_DAYS = 5
const TRAILING_BIG_WEEKS = 3

function toFiniteOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// Institutional nets use the strict nullable parser: a missing / '' / '--' /
// boolean component is UNKNOWN, never 0 股 (`Number('') === 0` fabricated a
// real-looking zero flow — #1109 residual 1). A published '0' stays 0.
function readForeignNet(row) {
  return toNullableNumber(row?.foreign ?? row?.Foreign_Investor ?? row?.foreignNet)
}

function readInvestmentNet(row) {
  return toNullableNumber(row?.investment ?? row?.Investment_Trust ?? row?.investmentNet)
}

function readDealerNet(row) {
  return toNullableNumber(row?.dealer ?? row?.Dealer_self ?? row?.Dealer_Hedging ?? row?.dealerNet)
}

function readInstitutionalTotalNet(row) {
  const explicitTotal = toNullableNumber(row?.total)
  if (explicitTotal != null) return explicitTotal
  const foreign = readForeignNet(row)
  const investment = readInvestmentNet(row)
  const dealer = readDealerNet(row)
  if (foreign == null || investment == null || dealer == null) return null
  return foreign + investment + dealer
}

function sortDatedRowsDesc(rows) {
  return rows
    .filter((r) => r && (r.date || r.Date))
    .sort((a, b) => String(b.date || b.Date).localeCompare(String(a.date || a.Date)))
}

function readLargeHolderLevel(row) {
  const level = toFiniteOrNull(row?.HoldingSharesLevel ?? row?.holdingSharesLevel ?? row?.level)
  return level == null ? null : level
}

function readLargeHolderPct(row) {
  const aggregatePct = toFiniteOrNull(
    row?.largeHolderPct ?? row?.large_holder_pct ?? row?.latest_pct
  )
  if (aggregatePct != null) {
    return { pct: aggregatePct, priority: 3 }
  }

  const level = readLargeHolderLevel(row)
  const rowPct = toFiniteOrNull(row?.Percent ?? row?.percent)
  if (rowPct == null) return null
  if (level === 15) {
    return { pct: rowPct, priority: 2 }
  }
  // Legacy/test fixtures used one already-aggregated row per week with no
  // HoldingSharesLevel. Keep accepting that shape, but never treat another
  // explicit level's percent as the 大戶 scalar.
  if (level == null) {
    return { pct: rowPct, priority: 1 }
  }
  return null
}

/**
 * Sum (foreign + investment + dealer) net over the most recent N rows,
 * normalized to 張 (lots, 1 張 = 1000 股).
 *
 * Both upstreams (TWSE T86, FinMind TaiwanStockInstitutionalInvestorsBuySell)
 * return values in 股. The verdict module's thresholds
 * (INST_STRONG_BUY_LOTS=1500, INST_BUY_LOTS=400) are in 張 — so the
 * conversion lives here once at aggregation time. Mirrors the convention
 * in `scripts/lib/podcast-finmind-fetcher.mjs` (`(buy - sell) / 1000`).
 *
 * Completeness (#1109 residual 1): a day counts only when all three actors are
 * known. One unknown actor on ANY day inside the window makes the window's
 * total unknown (null) — never a partial sum labeled as the N-day 法人 total,
 * and never a skipped day that still occupies a window slot.
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [days]
 * @returns {number | null} — sum in 張
 */
export function aggregateInstitutionalNet(rows, days = TRAILING_INST_DAYS) {
  return aggregateInstitutionalBreakdown(rows, days)?.total ?? null
}

/**
 * Sum each institutional actor over the most recent N rows, normalized to 張.
 * `total` IS aggregateInstitutionalNet(rows, days) (the net delegates here).
 *
 * Each actor sum is null unless that actor is known on every row in the window;
 * `total` is null unless every row in the window is complete. Returns null when
 * nothing at all is known.
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [days]
 * @returns {{ foreign: number | null, investment: number | null, dealer: number | null, total: number | null } | null}
 */
export function aggregateInstitutionalBreakdown(rows, days = TRAILING_INST_DAYS) {
  const window = resolveInstitutionalTradingWindow(rows, days)
  if (window.expectedDates.length === 0 || window.missingDates.length > 0) return null
  const foreign = sumInstitutionalWindowEntries(window, readForeignNet)
  const investment = sumInstitutionalWindowEntries(window, readInvestmentNet)
  const dealer = sumInstitutionalWindowEntries(window, readDealerNet)
  const total = sumInstitutionalWindowEntries(window, readInstitutionalTotalNet)
  if (foreign == null && investment == null && dealer == null && total == null) return null
  return {
    foreign: foreign == null ? null : foreign / 1000,
    investment: investment == null ? null : investment / 1000,
    dealer: dealer == null ? null : dealer / 1000,
    total: total == null ? null : total / 1000,
  }
}

/**
 * Latest-day foreign investor net buy/sell, normalized to 張. Multiple rows on
 * the same latest date are summed; null means no usable foreign field.
 *
 * @param {Array<Record<string, any>>} rows
 * @returns {number | null}
 */
export function aggregateLatestForeignNet(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const dated = rows.filter((r) => r && (r.date || r.Date))
  if (dated.length === 0) return null
  const latestDate = dated
    .map((r) => String(r.date || r.Date))
    .sort((a, b) => b.localeCompare(a))[0]
  let sum = 0
  let counted = 0
  for (const row of dated) {
    if (String(row.date || row.Date) !== latestDate) continue
    const foreign = readForeignNet(row)
    if (foreign == null) continue
    sum += foreign
    counted += 1
  }
  return counted === 0 ? null : sum / 1000 // 股 → 張
}

/**
 * Compute (latest balance − N-days-ago balance) / N-days-ago balance × 100.
 * Positive = 融資增（散戶追入·警示） / negative = 融資減（健康）.
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [days]
 * @returns {number | null}
 */
export function aggregateMarginChangePct(rows, days = TRAILING_MARGIN_DAYS) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const sorted = sortDatedRowsDesc(rows)
  const requiredRows = Number.isFinite(days) && days > 0 ? Math.trunc(days) : TRAILING_MARGIN_DAYS
  if (sorted.length < requiredRows) return null
  const latest = sorted[0]
  const baseline = sorted[requiredRows - 1]
  if (!latest || !baseline) return null
  const latestBal = toFiniteOrNull(
    latest.marginBalance ?? latest.MarginPurchaseTodayBalance ?? latest.margin_balance
  )
  const baselineBal = toFiniteOrNull(
    baseline.marginBalance ?? baseline.MarginPurchaseTodayBalance ?? baseline.margin_balance
  )
  if (latestBal == null || baselineBal == null) return null
  if (baselineBal === 0) return null
  return ((latestBal - baselineBal) / baselineBal) * 100
}

/**
 * The trading dates `aggregateInstitutionalNet` actually draws from: the dates of
 * the most-recent `days` rows (newest→oldest). Used by the cross-source reconcile
 * to prove the FinMind 5-day window covers the SAME dates as the TWSE snapshot's —
 * two windows with the same latest date can still differ on an interior day, which
 * would otherwise read as a (false) cross-source mismatch.
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [days]
 * @returns {string[]} newest→oldest ISO dates (≤ days)
 */
export function institutionalWindowDates(rows, days = TRAILING_INST_DAYS) {
  const window = resolveInstitutionalTradingWindow(rows, days)
  return window.entries.filter((entry) => entry.row != null).map((entry) => entry.date)
}

/**
 * The two trading dates `aggregateMarginChangePct` actually uses: [latest,
 * baseline]. An incomplete N-row window returns [] rather than relabeling a
 * 1–2-day move as the full 5-day metric. The interior days don't affect the
 * pct, so window equality for margin is exactly these two endpoints matching.
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [days]
 * @returns {string[]} [latestDate, baselineDate] or []
 */
export function marginWindowDates(rows, days = TRAILING_MARGIN_DAYS) {
  if (!Array.isArray(rows) || rows.length === 0) return []
  const sorted = sortDatedRowsDesc(rows)
  const requiredRows = Number.isFinite(days) && days > 0 ? Math.trunc(days) : TRAILING_MARGIN_DAYS
  if (sorted.length < requiredRows) return []
  const latest = sorted[0]
  const baseline = sorted[requiredRows - 1]
  if (!latest || !baseline) return []
  return [String(latest.date || latest.Date), String(baseline.date || baseline.Date)]
}

/**
 * Compute large-holder pct point change between the latest and Nth distinct
 * weekly snapshots. `weeks=3` means latest vs the third weekly observation in
 * the window (not a fallback to the nearest available row).
 * Positive = 大戶集中 / negative = 散戶分散.
 *
 * Accepts TDCC adapter rows with per-date `largeHolderPct`, raw
 * HoldingSharesLevel rows (using level 15 only), and legacy one-row-per-week
 * summary rows (`Percent` / `latest_pct`).
 *
 * @param {Array<Record<string, any>>} rows
 * @param {number} [weeks] latest vs the Nth distinct weekly snapshot. Floored to ≥2 (a delta
 *   needs two snapshots); non-finite/≤0 falls back to TRAILING_BIG_WEEKS.
 * @returns {number | null}
 */
export function aggregateLargeHolderDelta(rows, weeks = TRAILING_BIG_WEEKS) {
  if (!Array.isArray(rows) || rows.length < 2) return null
  const windowSize = Math.max(2, Math.floor(Number(weeks) || TRAILING_BIG_WEEKS))
  const byDate = new Map()
  for (const row of rows) {
    const date = row && (row.date || row.Date)
    if (!date) continue
    const candidate = readLargeHolderPct(row)
    if (!candidate) continue
    const key = String(date)
    const existing = byDate.get(key)
    if (!existing || candidate.priority > existing.priority) {
      byDate.set(key, { date: key, pct: candidate.pct, priority: candidate.priority })
    }
  }
  const snapshots = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date))
  if (snapshots.length < windowSize) return null
  const latest = snapshots[0]
  const baseline = snapshots[windowSize - 1]
  if (!latest || !baseline || latest.date === baseline.date) return null
  const latestPct = toFiniteOrNull(latest.pct)
  const baselinePct = toFiniteOrNull(baseline.pct)
  if (latestPct == null || baselinePct == null) return null
  return latestPct - baselinePct
}

/**
 * The most recent trading/snapshot date present in a set of raw rows — i.e. the
 * `asOf` of the metric this row-set produces. Mirrors the aggregators' own
 * recency rule (sort by `date`/`Date` desc, take the head) so a metric's value
 * and its `asOf` are always derived from the SAME latest row. Returns null when
 * no row carries a date (so the caller surfaces an honest "unknown freshness"
 * rather than inventing today's date).
 *
 * Used by `build-record.js` to stamp per-metric `asOf` for the chips page's
 * freshness kickers (§1 盤後更新 = inst/margin daily date; §3 大戶 本期 =
 * TDCC weekly date) without disturbing the scalar metric the verdict + 2σ gate
 * read.
 *
 * @param {Array<Record<string, any>>} rows
 * @returns {string | null} — YYYY-MM-DD, or null when no dated row exists
 */
export function latestRowDate(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  let latest = null
  for (const row of rows) {
    const d = row && (row.date || row.Date)
    if (!d) continue
    const s = String(d)
    if (latest == null || s.localeCompare(latest) > 0) latest = s
  }
  return latest
}

export const CHIP_AGGREGATION_WINDOWS = Object.freeze({
  TRAILING_INST_DAYS,
  TRAILING_MARGIN_DAYS,
  TRAILING_BIG_WEEKS,
})
