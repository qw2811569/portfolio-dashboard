// @ts-check
/**
 * podcast-finmind-fetcher.mjs
 *
 * Per-stock snapshot fetcher for podcast-cron.mjs.
 * Uses api/_lib/finmind-governor.js queryFinMindDataset() — the proper
 * server-side FinMind path (with token bucket, per-dataset cooldown).
 *
 * R3 fix (2026-05-30): returns time-series in addition to latest values so
 * scripts/lib/podcast-scoring.mjs can do real quantile-rank / z-score scoring.
 *
 * R2 fix S-A (2026-05-30): use queryFinMindDataset() not finmindMethods (which
 * proxies through /api/finmind Next.js route — unreachable in cron context).
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: explicit Number.isFinite guards.
 * Per memory project_external_data_sources: 0 values are NOT missing.
 */
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { getTaipeiClock } from '../../src/lib/datetime.js'
import {
  compareLargeHolderMetas,
  getTdccHoldingRowsForStock,
  TDCC_FINMIND_TOLERANCE_PCT,
} from '../../src/lib/dataAdapters/tdccLargeHolderAdapter.js'
import { resolveDegradedFreshness, tradingDaysSince } from '../../src/lib/freshness.js'

const DAILY_LOOKBACK_DAYS = 90 // 60 trading days ≈ 90 calendar days
const VALUATION_LOOKBACK_DAYS = 1120 // 3 years plus calendar slack for trading-day gaps.
const MONTHLY_LOOKBACK_DAYS = 1500 // ~48 months; needed for 3Y P/S proxy after TTM burn-in.
const PS_PROXY_LOOKBACK_DAYS = 1500
const HOLDING_DISTRIBUTION_LOOKBACK_DAYS = 45 // Weekly TDCC rows; enough for adjacent-week delta.
const ONE_DAY_MS = 24 * 60 * 60 * 1000
const PS_PROXY_MONTH_CAP = 48
const PS_PROXY_MIN_USABLE_WINDOWS = 24

function isoDaysAgo(days, baseDate = new Date()) {
  const d = new Date(baseDate.getTime())
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

function todayISO(baseDate = new Date()) {
  return baseDate.toISOString().slice(0, 10)
}

function sortByDateAsc(rows) {
  return [...rows].sort((a, b) => (a?.date < b?.date ? -1 : a?.date > b?.date ? 1 : 0))
}

function resolveSnapshotFreshness(snapshotAsOf, now) {
  const clock = getTaipeiClock(now)
  const payload = snapshotAsOf ? { date: snapshotAsOf } : null
  const freshness = resolveDegradedFreshness({ payload, storeType: 'daily', now })
  const asOf = freshness.asOf || snapshotAsOf || null
  return {
    snapshot_as_of: asOf,
    snapshot_freshness_status: freshness.status || 'missing',
    snapshot_freshness_reason: freshness.reason || null,
    snapshot_lag_trading_days: asOf ? tradingDaysSince(asOf, clock.marketDate) : null,
  }
}

function pickLatestNumeric(sortedAsc, key) {
  for (let i = sortedAsc.length - 1; i >= 0; i -= 1) {
    const v = sortedAsc[i]?.[key]
    if (v == null) continue
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return null
}

function finiteOrNull(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function percentOrNull(value) {
  const percent = finiteOrNull(value)
  if (percent == null || percent < 0 || percent > 100) return null
  return percent
}

function roundPointChange(value) {
  return Number(value.toFixed(4))
}

function emptyHoldingDistributionMeta(status = 'warning', extra = {}) {
  return {
    latest_as_of: null,
    prev_as_of: null,
    latest_pct: null,
    prev_pct: null,
    delta: null,
    source: null,
    status,
    ...extra,
  }
}

function classifyError(err) {
  const code = err?.code || ''
  const msg = String(err?.message || err || '')
  if (code === 'rate_limited' || /rate.?limit|429|402|upper.?limit/i.test(msg)) {
    return 'rate_limited'
  }
  return 'failed'
}

/**
 * Fetch one dataset for a stock with proper error classification.
 *
 * @param {string} datasetKey
 * @param {string} code
 * @param {{ startDate: string, endDate: string }} dates
 */
async function fetchOne(datasetKey, code, { startDate, endDate }, query = queryFinMindDataset) {
  try {
    const rows = await query(datasetKey, { code, startDate, endDate })
    return { rows: Array.isArray(rows) ? rows : [], status: 'ok' }
  } catch (err) {
    if (err?.code === 'RESEARCH_FINMIND_BLOCKED') throw err
    return {
      rows: [],
      status: classifyError(err),
      error: `${datasetKey}: ${String(err?.message || err).slice(0, 120)}`,
    }
  }
}

async function fetchTdccHoldingDistributionRows(code, opts = {}) {
  const fetchTdccHoldingRowsForStock =
    opts.fetchTdccHoldingRowsForStock || getTdccHoldingRowsForStock
  try {
    const rows = await fetchTdccHoldingRowsForStock(code, {
      now: opts.now,
      logger: opts.logger || console,
    })
    return {
      rows: Array.isArray(rows) ? rows : [],
      status: Array.isArray(rows) && rows.length > 0 ? 'ok' : 'unavailable',
    }
  } catch (err) {
    return {
      rows: [],
      status: 'failed',
      error: `tdcc: ${String(err?.message || err).slice(0, 120)}`,
    }
  }
}

/**
 * Aggregate institutional rows → per-date foreign-investor net (張).
 * @param {any[]} rows
 * @returns {Array<{date:string, net:number}>}
 */
function buildForeignNetSeries(rows) {
  if (!Array.isArray(rows)) return []
  const byDate = new Map()
  for (const r of rows) {
    if (r?.name !== 'Foreign_Investor') continue
    const date = r?.date
    if (!date) continue
    const buy = Number(r.buy)
    const sell = Number(r.sell)
    if (Number.isFinite(buy) && Number.isFinite(sell)) {
      byDate.set(date, (buy - sell) / 1000) // 股 → 張
    }
  }
  return [...byDate.entries()]
    .map(([date, net]) => ({ date, net }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

/**
 * Aggregate institutional rows → per-date investment-trust net (張).
 * @param {any[]} rows
 * @returns {Array<{date:string, net:number}>}
 */
export function buildInvestmentTrustNetSeries(rows) {
  if (!Array.isArray(rows)) return []
  const byDate = new Map()
  for (const r of rows) {
    if (r?.name !== 'Investment_Trust') continue
    const date = r?.date
    if (!date) continue
    const buy = Number(r.buy)
    const sell = Number(r.sell)
    if (Number.isFinite(buy) && Number.isFinite(sell)) {
      byDate.set(date, (buy - sell) / 1000) // 股 → 張
    }
  }
  return [...byDate.entries()]
    .map(([date, net]) => ({ date, net }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

function normalizeHoldingLevel(value) {
  if (value == null) return ''
  return String(value).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

function isLargeHolderLevel(value) {
  const level = normalizeHoldingLevel(value)
  if (!level) return false
  if (/合計|總計|total/.test(level)) return false
  if (/差異|調整/.test(level)) return false

  if (/^\d+$/.test(level)) {
    return Number(level) === 15
  }

  const compact = level.replace(/[，,]/g, '')
  const lowerBoundMatch = compact.match(/\d+/)
  if (!lowerBoundMatch) return false
  const lowerBound = Number(lowerBoundMatch[0])
  return Number.isFinite(lowerBound) && lowerBound >= 1_000_001
}

function normalizeHoldingDate(value) {
  if (value == null) return null
  const text = String(value).trim()
  const iso = /^\d{8}$/.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
    : text
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const ms = Date.parse(`${iso}T00:00:00Z`)
  if (!Number.isFinite(ms)) return null
  return { iso, ms }
}

function holdingPctPointToNumber(point) {
  if (!point || point.hasInvalid || !point.hasValid) return null
  return roundPointChange(point.percent)
}

/**
 * Extract TDCC level-15 (1,000,001+ shares) holder percentage week-over-week.
 *
 * @param {any[]} rows FinMind TaiwanStockHoldingSharesPer rows.
 * @returns {{
 *   latest_pct: number|null,
 *   prev_pct: number|null,
 *   latest_as_of: string|null,
 *   prev_as_of: string|null,
 *   delta: number|null,
 *   status: 'ok'|'warning',
 *   warning?: string,
 * }}
 */
export function extractLargeHolderPctSeries(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return emptyHoldingDistributionMeta('warning', { warning: 'no_rows' })
  }

  const byDate = new Map()
  for (const row of rows) {
    if (!isLargeHolderLevel(row?.HoldingSharesLevel)) continue
    const parsedDate = normalizeHoldingDate(row?.date)
    if (!parsedDate) continue

    const pct = percentOrNull(row?.percent)
    const point = byDate.get(parsedDate.iso) || {
      ms: parsedDate.ms,
      percent: 0,
      hasValid: false,
      hasInvalid: false,
    }
    if (pct == null) {
      point.hasInvalid = true
    } else {
      point.percent += pct
      point.hasValid = true
    }
    byDate.set(parsedDate.iso, point)
  }

  const entries = [...byDate.entries()].sort((a, b) => a[1].ms - b[1].ms)
  if (entries.length === 0) {
    return emptyHoldingDistributionMeta('warning', { warning: 'no_large_holder_rows' })
  }

  const [latest_as_of, latestPoint] = entries[entries.length - 1]
  const prevEntry = entries.length >= 2 ? entries[entries.length - 2] : null
  const prev_as_of = prevEntry?.[0] || null
  const prevPoint = prevEntry?.[1] || null
  const latest_pct = holdingPctPointToNumber(latestPoint)
  const prev_pct = holdingPctPointToNumber(prevPoint)

  if (!prevEntry) {
    return {
      latest_pct,
      prev_pct: null,
      latest_as_of,
      prev_as_of: null,
      delta: null,
      status: 'warning',
      warning: 'missing_previous_week',
    }
  }

  if (latest_pct == null || prev_pct == null) {
    return {
      latest_pct,
      prev_pct,
      latest_as_of,
      prev_as_of,
      delta: null,
      status: 'warning',
      warning: 'invalid_percent',
    }
  }

  const weekGapDays = Math.round((latestPoint.ms - prevPoint.ms) / ONE_DAY_MS)
  if (weekGapDays < 5 || weekGapDays > 9) {
    return {
      latest_pct,
      prev_pct,
      latest_as_of,
      prev_as_of,
      delta: null,
      status: 'warning',
      warning: `non_adjacent_week_gap_${weekGapDays}_days`,
    }
  }

  return {
    latest_pct,
    prev_pct,
    latest_as_of,
    prev_as_of,
    delta: roundPointChange(latest_pct - prev_pct),
    status: 'ok',
  }
}

function summarizeHoldingMeta(meta, source) {
  return {
    source,
    latest_as_of: meta.latest_as_of,
    prev_as_of: meta.prev_as_of,
    latest_pct: meta.latest_pct,
    prev_pct: meta.prev_pct,
    delta: meta.delta,
    status: meta.status,
    ...(meta.warning ? { warning: meta.warning } : {}),
  }
}

function resolveHoldingDistributionMeta({
  finmindResult,
  tdccResult,
  tolerancePct = TDCC_FINMIND_TOLERANCE_PCT,
}) {
  const tdccMeta =
    tdccResult?.status === 'ok'
      ? { ...extractLargeHolderPctSeries(tdccResult.rows), source: 'tdcc' }
      : null

  if (finmindResult?.status === 'ok') {
    const finmindMeta = {
      ...extractLargeHolderPctSeries(finmindResult.rows),
      source: 'finmind',
    }

    if (!tdccMeta) {
      return {
        meta: finmindMeta,
        delta: finmindMeta.delta,
        source: 'finmind',
        hasTdccRows: false,
      }
    }

    const comparison = compareLargeHolderMetas(finmindMeta, tdccMeta, { tolerancePct })
    const shadow = summarizeHoldingMeta(tdccMeta, 'tdcc')
    if (comparison.reason === 'date_mismatch') {
      shadow.warning = 'shadow_date_mismatch'
      if (comparison.tdccDate) shadow.date = comparison.tdccDate
      return {
        meta: {
          ...finmindMeta,
          source_conflict: false,
          reason: comparison.reason,
          shadow,
        },
        delta: finmindMeta.delta,
        source: 'finmind',
        hasTdccRows: true,
      }
    }

    if (comparison.sourceConflict) {
      return {
        meta: {
          ...finmindMeta,
          delta: null,
          status: 'warning',
          warning: 'source_conflict',
          source_conflict: true,
          reason: comparison.reason,
          shadow,
        },
        delta: null,
        source: 'finmind',
        hasTdccRows: true,
      }
    }

    return {
      meta: {
        ...finmindMeta,
        source_conflict: false,
        ...(comparison.comparable ? { source_diff_pct: comparison.diffPct } : {}),
        shadow,
      },
      delta: finmindMeta.delta,
      source: 'finmind',
      hasTdccRows: true,
    }
  }

  if (tdccMeta) {
    return {
      meta: tdccMeta,
      delta: tdccMeta.delta,
      source: 'tdcc',
      hasTdccRows: true,
    }
  }

  return {
    meta: emptyHoldingDistributionMeta('unavailable', {
      source: null,
      error: finmindResult?.error || tdccResult?.error || 'holdingDistribution unavailable',
      ...(tdccResult?.error ? { tdcc_error: tdccResult.error } : {}),
    }),
    delta: null,
    source: null,
    hasTdccRows: false,
  }
}

/**
 * Compute revenue YoY % series from monthly revenue rows.
 * @param {any[]} rows
 * @returns {{ latestYoY: number|null, history12mYoY: (number|null)[] }}
 */
export function computeRevenueYoYSeries(rows) {
  if (!Array.isArray(rows) || rows.length < 2) {
    return { latestYoY: null, history12mYoY: [] }
  }
  // Sort newest first. Keep rows with a valid year/month even when revenue is
  // null (e.g. latest month not yet reported) — dropping them lets an OLDER month
  // masquerade as the latest and feed a stale YoY into growth scoring (Codex P1#1).
  const sorted = [...rows]
    .map((r) => ({
      year: finiteOrNull(r?.revenue_year),
      month: finiteOrNull(r?.revenue_month),
      revenue: finiteOrNull(r?.revenue), // may be null → that month's YoY is null
    }))
    .filter(
      (r) => Number.isFinite(r.year) && Number.isFinite(r.month) && r.month >= 1 && r.month <= 12
    )
    .sort((a, b) => b.year - a.year || b.month - a.month)

  if (sorted.length === 0) return { latestYoY: null, history12mYoY: [] }

  // Lookup only over months that actually have revenue.
  const lookup = new Map(
    sorted.filter((r) => Number.isFinite(r.revenue)).map((r) => [`${r.year}-${r.month}`, r.revenue])
  )
  const yoyByMonth = sorted.map((r) => {
    if (!Number.isFinite(r.revenue)) return null // this month not yet reported
    const prev = lookup.get(`${r.year - 1}-${r.month}`)
    if (prev == null || prev === 0) return null
    return ((r.revenue - prev) / prev) * 100
  })

  return {
    latestYoY: yoyByMonth[0] ?? null, // null when the latest month's revenue is missing
    history12mYoY: yoyByMonth.slice(0, 12),
  }
}

/**
 * Build monthly raw close lookup by taking each YYYY-MM's last valid trading-day close.
 * Missing months are intentionally omitted (no carry-forward).
 *
 * @param {any[]} rows
 * @returns {Record<string, number>}
 */
export function buildMonthEndPriceByMonth(rows) {
  if (!Array.isArray(rows)) return {}
  const byMonth = new Map()
  for (const row of rows) {
    const date = typeof row?.date === 'string' ? row.date : ''
    if (!/^\d{4}-\d{2}-\d{2}/.test(date)) continue
    const close = finiteOrNull(row?.close)
    if (close == null) continue
    const month = date.slice(0, 7)
    const prev = byMonth.get(month)
    if (!prev || date > prev.date) byMonth.set(month, { date, close })
  }
  return Object.fromEntries([...byMonth.entries()].map(([month, point]) => [month, point.close]))
}

/**
 * Build revenue lookup by the revenue's business month, not the announcement date.
 *
 * @param {any[]} rows
 * @returns {Record<string, number>}
 */
export function buildRevenueByMonth(rows) {
  if (!Array.isArray(rows)) return {}
  const out = {}
  for (const row of rows) {
    const year = finiteOrNull(row?.revenue_year)
    const month = finiteOrNull(row?.revenue_month)
    const revenue = finiteOrNull(row?.revenue)
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) continue
    if (revenue == null) continue
    out[`${year}-${String(month).padStart(2, '0')}`] = revenue
  }
  return out
}

function monthIndex(key) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key || ''))
  if (!m) return NaN
  return Number(m[1]) * 12 + Number(m[2]) - 1
}

function countUsablePsTtmWindows(months, revenueByMonth, priceByMonth) {
  let count = 0
  for (let i = 11; i < months.length; i += 1) {
    const win = months.slice(i - 11, i + 1)
    if (monthIndex(win[11]) - monthIndex(win[0]) !== 11) continue
    const revenue = win.map((k) => Number(revenueByMonth[k]))
    if (revenue.some((v) => !Number.isFinite(v))) continue
    const ttm = revenue.reduce((sum, v) => sum + v, 0)
    const price = Number(priceByMonth[win[11]])
    if (ttm > 0 && Number.isFinite(price)) count += 1
  }
  return count
}

function maybeAttachPsProxySeries(series, { revenueRows, priceRows }) {
  const revenueByMonthAll = buildRevenueByMonth(revenueRows)
  const priceByMonthAll = buildMonthEndPriceByMonth(priceRows)
  const months = Object.keys(priceByMonthAll)
    .filter((month) => Object.prototype.hasOwnProperty.call(revenueByMonthAll, month))
    .sort()
    .slice(-PS_PROXY_MONTH_CAP)
  const usableWindows = countUsablePsTtmWindows(months, revenueByMonthAll, priceByMonthAll)
  if (usableWindows < PS_PROXY_MIN_USABLE_WINDOWS) return

  series.psMonths = months
  series.revenueByMonth = Object.fromEntries(
    months.map((month) => [month, revenueByMonthAll[month]])
  )
  series.priceByMonth = Object.fromEntries(months.map((month) => [month, priceByMonthAll[month]]))
}

/**
 * Fetch per-stock snapshot for podcast-cron, with time-series for scoring.
 *
 * @param {string} code
 * @param {{ now?: Date, queryFinMindDataset?: typeof queryFinMindDataset }} [opts]
 * @returns {Promise<{
 *   fields: { price: number|null, adjusted_price: number|null, foreign_net_shares: number|null, per: number|null, pbr: number|null, rev_yoy_pct: number|null },
 *   series: {
 *     priceHistory60d: number[],
 *     priceHistory20d: number[],
 *     adjustedPriceHistory60d: number[],
 *     adjustedPriceHistory20d: number[],
 *     adjustedPriceBasis: 'adjusted'|null,
 *     perHistory60d: number[],
 *     perHistory3y: number[],
 *     foreignRecent5d: number[],
 *     foreignHistory60d: number[],
 *     investmentRecent5d: number[],
 *     investmentHistory60d: number[],
 *     largeHolderPctPointChange: number|null,
 *     holdingDistributionMeta: {
 *       latest_as_of: string|null,
 *       prev_as_of: string|null,
 *       latest_pct: number|null,
 *       prev_pct: number|null,
 *       delta: number|null,
 *       status: string,
 *       warning?: string,
 *       error?: string,
 *     },
 *     revYoYHistory12m: (number|null)[],
 *     psMonths?: string[],
 *     revenueByMonth?: Record<string, number>,
 *     priceByMonth?: Record<string, number>,
 *   },
 *   sources: string[],
 *   rateLimited: string[],
 *   failed: string[],
 *   snapshot_age_minutes: number | null,
 *   snapshot_as_of: string | null,
 *   snapshot_freshness_status: 'fresh' | 'stale' | 'missing',
 *   snapshot_freshness_reason: string | null,
 *   snapshot_lag_trading_days: number | null,
 * }>}
 *
 * snapshot_age_minutes is null (NOT 0) when it cannot be determined (e.g. price
 * fetch failed) — 0 would masquerade as fresh and pass the freshness gate. The
 * decision gate + confidence both treat non-finite age as stale. Per memory
 * feedback_number_null_zero_trap.
 */
export async function fetchStockSnapshot(code, opts = {}) {
  // Research callers supply a scoped query; production retains the original default.
  const query = opts.queryFinMindDataset || queryFinMindDataset
  const now = opts.now || new Date()
  const dailyDates = {
    startDate: isoDaysAgo(DAILY_LOOKBACK_DAYS, now),
    endDate: todayISO(now),
  }
  const valuationDates = {
    startDate: isoDaysAgo(VALUATION_LOOKBACK_DAYS, now),
    endDate: todayISO(now),
  }
  const monthlyDates = {
    startDate: isoDaysAgo(MONTHLY_LOOKBACK_DAYS, now),
    endDate: todayISO(now),
  }
  const psDates = {
    startDate: isoDaysAgo(PS_PROXY_LOOKBACK_DAYS, now),
    endDate: todayISO(now),
  }
  const holdingDistributionDates = {
    startDate: isoDaysAgo(HOLDING_DISTRIBUTION_LOOKBACK_DAYS, now),
    endDate: todayISO(now),
  }

  const fields = {
    price: null,
    adjusted_price: null,
    foreign_net_shares: null,
    per: null,
    pbr: null,
    rev_yoy_pct: null,
  }
  const series = {
    priceHistory60d: /** @type {number[]} */ ([]),
    priceHistory20d: /** @type {number[]} */ ([]),
    adjustedPriceHistory60d: /** @type {number[]} */ ([]),
    adjustedPriceHistory20d: /** @type {number[]} */ ([]),
    adjustedPriceBasis: /** @type {'adjusted'|null} */ (null),
    perHistory60d: /** @type {number[]} */ ([]),
    perHistory3y: /** @type {number[]} */ ([]),
    pbrHistory3y: /** @type {number[]} */ ([]),
    epsHistory: /** @type {number[]} */ ([]),
    foreignRecent5d: /** @type {number[]} */ ([]),
    foreignHistory60d: /** @type {number[]} */ ([]),
    investmentRecent5d: /** @type {number[]} */ ([]),
    investmentHistory60d: /** @type {number[]} */ ([]),
    largeHolderPctPointChange: /** @type {number|null} */ (null),
    holdingDistributionMeta: emptyHoldingDistributionMeta('unavailable'),
    revYoYHistory12m: /** @type {(number|null)[]} */ ([]),
  }
  const sources = new Set()
  const rateLimited = new Set()
  const failed = new Set()

  const [
    priceR,
    adjustedPriceR,
    instR,
    valR,
    revR,
    holdingDistributionR,
    tdccHoldingDistributionR,
    financialsR,
    priceLongR,
  ] = await Promise.all([
    fetchOne('price', code, dailyDates, query),
    fetchOne('adjustedPrice', code, dailyDates, query),
    fetchOne('institutional', code, dailyDates, query),
    fetchOne('valuation', code, valuationDates, query),
    fetchOne('revenue', code, monthlyDates, query),
    fetchOne('holdingDistribution', code, holdingDistributionDates, query),
    fetchTdccHoldingDistributionRows(code, opts),
    // EPS history (財報) for valuation 股性 classification (P/E vs P/S). 3Y window
    // (valuationDates) yields ~12 quarters. Non-decision telemetry: failure only
    // weakens 尺 selection, never blocks the run.
    fetchOne('financials', code, valuationDates, query),
    // Optional long price for P/S proxy. Failures stay local to series enrichment and
    // must not affect freshness, level, or top-level failed/rateLimited telemetry.
    fetchOne('price', code, psDates, query),
  ])

  // Price + series
  if (priceR.status === 'ok') {
    sources.add('FinMind')
    const sortedAsc = sortByDateAsc(priceR.rows)
    const closes = sortedAsc.map((r) => Number(r?.close)).filter((v) => Number.isFinite(v))
    fields.price = closes.length ? closes[closes.length - 1] : null
    series.priceHistory60d = closes.slice(-60)
    series.priceHistory20d = closes.slice(-20)
  } else if (priceR.status === 'rate_limited') {
    rateLimited.add('FinMind:price')
  } else {
    failed.add('FinMind:price')
  }

  // Adjusted price is the sole basis for 1M/3M momentum and run-up penalties.
  // Keep raw price above for quote/display consumers; never mix the two bases.
  if (adjustedPriceR.status === 'ok') {
    sources.add('FinMind')
    const closes = sortByDateAsc(adjustedPriceR.rows)
      .map((r) => Number(r?.close))
      .filter((v) => Number.isFinite(v))
    fields.adjusted_price = closes.length ? closes.at(-1) : null
    series.adjustedPriceHistory60d = closes.slice(-60)
    series.adjustedPriceHistory20d = closes.slice(-20)
    series.adjustedPriceBasis = closes.length ? 'adjusted' : null
  } else if (adjustedPriceR.status === 'rate_limited') {
    rateLimited.add('FinMind:adjustedPrice')
  } else {
    failed.add('FinMind:adjustedPrice')
  }

  // Institutional foreign net + 5D / 60D series
  if (instR.status === 'ok') {
    sources.add('FinMind')
    const netSeries = buildForeignNetSeries(instR.rows)
    if (netSeries.length > 0) {
      fields.foreign_net_shares = netSeries[netSeries.length - 1].net
      series.foreignRecent5d = netSeries.slice(-5).map((r) => r.net)
      series.foreignHistory60d = netSeries.slice(-60).map((r) => r.net)
    }
    const investmentNetSeries = buildInvestmentTrustNetSeries(instR.rows)
    series.investmentRecent5d = investmentNetSeries.slice(-5).map((r) => r.net)
    series.investmentHistory60d = investmentNetSeries.slice(-60).map((r) => r.net)
  } else if (instR.status === 'rate_limited') {
    rateLimited.add('FinMind:institutional')
  } else {
    failed.add('FinMind:institutional')
  }

  // Valuation (PER / PBR) + PER history
  if (valR.status === 'ok') {
    sources.add('FinMind')
    const sortedAsc = sortByDateAsc(valR.rows)
    fields.per = pickLatestNumeric(sortedAsc, 'PER')
    fields.pbr = pickLatestNumeric(sortedAsc, 'PBR')
    series.perHistory60d = sortedAsc
      .map((r) => Number(r?.PER))
      .filter((v) => Number.isFinite(v))
      .slice(-60)
    series.perHistory3y = sortedAsc.map((r) => Number(r?.PER)).filter((v) => Number.isFinite(v))
    series.pbrHistory3y = sortedAsc.map((r) => Number(r?.PBR)).filter((v) => Number.isFinite(v))
  } else if (valR.status === 'rate_limited') {
    rateLimited.add('FinMind:valuation')
  } else {
    failed.add('FinMind:valuation')
  }

  // EPS history (財報) → valuation 股性 classification. Quarterly EPS, oldest→newest.
  // Non-decision telemetry (mirrors holdingDistribution): a financials failure leaves
  // epsHistory empty and only weakens 尺 selection (classifier falls to P/B). It must NOT
  // pollute top-level failed/rateLimited, which drive the run level/decision.
  if (financialsR.status === 'ok') {
    sources.add('FinMind')
    series.epsHistory = sortByDateAsc(financialsR.rows)
      .filter((r) => /^EPS$/i.test(String(r?.type)))
      .map((r) => Number(r?.value))
      .filter((v) => Number.isFinite(v))
  }

  // Revenue YoY series
  if (revR.status === 'ok') {
    sources.add('FinMind')
    const { latestYoY, history12mYoY } = computeRevenueYoYSeries(revR.rows)
    fields.rev_yoy_pct = latestYoY
    series.revYoYHistory12m = history12mYoY
    if (priceLongR.status === 'ok') {
      maybeAttachPsProxySeries(series, { revenueRows: revR.rows, priceRows: priceLongR.rows })
    }
  } else if (revR.status === 'rate_limited') {
    rateLimited.add('FinMind:revenue')
  } else {
    failed.add('FinMind:revenue')
  }

  // Optional Backer dataset plus TDCC shadow/fallback: keep failures in series meta only
  // so PR-A does not alter top-level failed/rateLimited decision telemetry.
  const holdingDistribution = resolveHoldingDistributionMeta({
    finmindResult: holdingDistributionR,
    tdccResult: tdccHoldingDistributionR,
  })
  series.holdingDistributionMeta = holdingDistribution.meta
  series.largeHolderPctPointChange = holdingDistribution.delta
  if (holdingDistribution.hasTdccRows) sources.add('TDCC')

  // Snapshot age vs latest price row date (close at 13:30 Asia/Taipei).
  // null (NOT 0) when undeterminable: 0 would look fresh and pass the gate.
  let snapshotAsOf = null
  let snapshotAgeMin = null
  if (priceR.status === 'ok' && priceR.rows.length > 0) {
    const lastDate = sortByDateAsc(priceR.rows).slice(-1)[0]?.date
    if (lastDate) {
      snapshotAsOf = lastDate
      const rowDate = new Date(lastDate + 'T13:30:00+08:00')
      snapshotAgeMin = Math.max(0, Math.round((now.getTime() - rowDate.getTime()) / 60_000))
    }
  }
  const snapshotFreshness = resolveSnapshotFreshness(snapshotAsOf, now)

  return {
    fields,
    series,
    sources: [...sources],
    rateLimited: [...rateLimited],
    failed: [...failed],
    snapshot_age_minutes: snapshotAgeMin,
    ...snapshotFreshness,
  }
}

/**
 * Fetch the daily open/close price series for a stock over [startDate, endDate]
 * via the governed FinMind `price` dataset. Used by the return-reconciliation
 * table (報酬對帳表). FinMind returns trading-day rows only, normalized here to
 * `{ date, open, close }`.
 *
 * @param {string} code
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @returns {Promise<Array<{ date: string, open: number|null, close: number|null }>>}
 */
export async function fetchPriceSeries(code, startDate, endDate) {
  const { rows, status } = await fetchOne('price', code, { startDate, endDate })
  if (status !== 'ok') return []
  return sortByDateAsc(rows)
    .filter((r) => r && typeof r.date === 'string')
    .map((r) => ({
      date: r.date,
      open: numOrNull(r.open ?? r.Open ?? r.opening_price),
      close: numOrNull(r.close ?? r.Close ?? r.closing_price),
    }))
}

/** @param {unknown} v */
function numOrNull(v) {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Fetch the ADJUSTED (後復權) daily open/close series via the governed FinMind
 * `adjustedPrice` dataset (TaiwanStockPriceAdj). This is the PRIMARY total-return
 * series for the reconciliation table — corporate-action-complete. Same shape as
 * fetchPriceSeries so total-return-calc can pick endpoints from ONE vintage.
 *
 * @param {string} code
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @returns {Promise<Array<{ date: string, open: number|null, close: number|null }>>}
 */
export async function fetchAdjustedPriceSeries(code, startDate, endDate) {
  const { rows, status } = await fetchOne('adjustedPrice', code, { startDate, endDate })
  if (status !== 'ok') return []
  return sortByDateAsc(rows)
    .filter((r) => r && typeof r.date === 'string')
    .map((r) => ({
      date: r.date,
      open: numOrNull(r.open ?? r.Open ?? r.opening_price),
      close: numOrNull(r.close ?? r.Close ?? r.closing_price),
    }))
}

/**
 * Fetch the whole-market par-value-change table ONCE per reconciliation run. The
 * FinMind TaiwanStockParValueChange dataset REJECTS data_id (400), so we fetch the
 * whole table (governor drops an empty code) — it is tiny (~13 rows / 5y). Returns
 * `{ rows, status }` so the caller can propagate a fetch failure into per-stock
 * coverage (never silently assume "no par-value event").
 *
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @returns {Promise<{ rows: any[], status: string }>}
 */
export async function fetchParValueChangeTable(startDate, endDate) {
  const { rows, status } = await fetchOne('parValueChange', '', { startDate, endDate })
  return { rows: Array.isArray(rows) ? rows : [], status }
}

/**
 * Fetch the per-stock corporate-action event rows the B1 factor-chain oracle needs
 * (dividend result + split + capital reduction), plus filter the pre-fetched
 * whole-market par-value table by stock_id. Returns the raw rows keyed for
 * total-return-calc's normalizeCorporateActions, and a `sourceStatus` map so a
 * failed source becomes coverage='incomplete' downstream (Codex 強制接縫①: never
 * assume 0 events on a fetch failure).
 *
 * @param {string} code
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @param {{ parValueTable?: { rows: any[], status: string } | null }} [opts]
 */
export async function fetchCorporateActionEvents(code, startDate, endDate, opts = {}) {
  const [divR, splitR, reductionR] = await Promise.all([
    fetchOne('dividendResult', code, { startDate, endDate }),
    fetchOne('split', code, { startDate, endDate }),
    fetchOne('capitalReductionReferencePrice', code, { startDate, endDate }),
  ])
  const parTable = opts.parValueTable || null
  const parRows =
    parTable && parTable.status === 'ok'
      ? (parTable.rows || []).filter(
          (r) => String(r?.stock_id || '').trim() === String(code).trim()
        )
      : []
  // Par-value rows use before_close/after_ref_close; normalize to before_price/
  // after_price so total-return-calc reads them uniformly.
  const parValueChangeRows = parRows.map((r) => ({
    date: r?.date,
    before_price: r?.before_close,
    after_price: r?.after_ref_close,
  }))
  return {
    dividendResultRows: divR.rows,
    splitRows: splitR.rows,
    capitalReductionRows: reductionR.rows,
    parValueChangeRows,
    sourceStatus: {
      dividendResult: divR.status,
      split: splitR.status,
      capitalReduction: reductionR.status,
      // A failed/absent whole-table fetch makes EVERY stock's par-value coverage
      // unverifiable — propagate it rather than assume no par-value event.
      parValueChange: parTable ? parTable.status : 'unavailable',
    },
  }
}

/**
 * PR-3b-3 — B2 catalog identity input: the current `TaiwanStockInfo` registry snapshot
 * for a code. May return MULTIPLE rows (FinMind lists a stock under BOTH its umbrella
 * sector AND a sub-sector), returned verbatim for `buildB2Identity` to collapse.
 * Fail-soft to `[]` (a missing registry → identity `not-in-registry` → shadow withheld).
 * @param {string} code
 * @returns {Promise<Array<{stock_id?:any,industry_category?:any,type?:any,date?:any,stock_name?:any}>>}
 */
export async function fetchStockInfoRows(code) {
  const { rows, status } = await fetchOne('stockInfo', code, { startDate: '', endDate: '' })
  return status === 'ok' ? rows : []
}

/**
 * PR-3b-3 — B2 identity `valid_from` lower bound: the earliest retained official trading
 * date for a code (min date over full price history). "Earliest retained" may post-date
 * the true first trade, which only makes the `valid_from <= window.start` gate STRICTER
 * (the safe direction for a shadow — it can never falsely pass a stock that should fail).
 * Null on absence.
 * @param {string} code
 * @returns {Promise<string|null>}
 */
export async function fetchFirstTradingDate(code) {
  const { rows, status } = await fetchOne('price', code, { startDate: '1990-01-01', endDate: '' })
  if (status !== 'ok') return null
  let min = null
  for (const r of rows) {
    const d = r && r.date
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && (min === null || d < min)) min = d
  }
  return min
}
