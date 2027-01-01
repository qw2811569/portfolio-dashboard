// @ts-check
import {
  getHoldingMarketValue,
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  resolveHoldingMarketValue as resolveCanonicalHoldingMarketValue,
} from './holdings.js'
import {
  normalizeHoldingCode,
  pairDailyChanges,
  resolveRowExactTodayPnl,
} from './dailyPnlAggregate.js'
import {
  applyCurrentDayQuoteToHolding,
  hasDayQuote,
  summarizeDayValuation,
} from './dayValuation.js'
import { isInvalidQtyLike, isMissingPriceLike } from './holdingDisplayMetrics.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from './numericUtils.js'
import { collectStopLossTriggered, isStopLossTriggered } from './stopLossState.js'

export { normalizeHoldingCode }

export const HOLDINGS_GLANCE_METRIC_MODES = Object.freeze({
  TODAY: 'today',
  DAILY: 'today',
  CUMULATIVE: 'cumulative',
})

export const HOLDINGS_GLANCE_VIEW_MODES = Object.freeze({
  SPECTRUM: 'spectrum',
  AGATE: 'agate',
  BROADSHEET: 'agate',
  LIST: 'list',
})

const EMPTY_COUNTS = Object.freeze({
  順風: 0,
  逆風: 0,
  當沖: 0,
})

function isDailyMode(metricMode) {
  return metricMode === HOLDINGS_GLANCE_METRIC_MODES.TODAY || metricMode === 'daily'
}

function hasDailyChangeRows(dailyReport = null) {
  return Array.isArray(dailyReport?.changes)
}

function isTodayPnlNotApplicable(holding = {}, dailyChange = null) {
  const code = normalizeHoldingCode(holding?.code)
  const instrumentText = [
    holding?.type,
    holding?.kind,
    holding?.assetType,
    holding?.instrumentType,
    holding?.category,
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' ')
  if (code === 'CASH' || code === 'TWD' || /(^|\s)(cash|現金)(\s|$)/i.test(instrumentText)) {
    return true
  }

  const applicabilityFlags = [
    dailyChange?.todayPnlApplicable,
    dailyChange?.dailyPnlApplicable,
    holding?.todayPnlApplicable,
    holding?.dailyPnlApplicable,
  ]
  if (applicabilityFlags.some((value) => value === false)) return true

  const applicabilityStatus = [
    dailyChange?.todayPnlStatus,
    dailyChange?.dailyPnlStatus,
    dailyChange?.coverageStatus,
    dailyChange?.todayPnlUnavailableReason,
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' ')
  return /not[-_ ]?applicable|inapplicable|不適用/i.test(applicabilityStatus)
}

function expectsTodayPnl(holding = {}, dailyChange = null) {
  const qty = toNullableNumber(holding?.qty)
  if (qty != null && qty <= 0) return false
  return !isTodayPnlNotApplicable(holding, dailyChange)
}

function pickNullableNumber(row, keys = []) {
  for (const key of keys) {
    const candidate = parseFormattedNumber(row?.[key])
    if (candidate != null) return candidate
  }
  return null
}

function resolveHoldingMarketValue(holding = {}) {
  return resolveCanonicalHoldingMarketValue(holding, {
    fallbackFields: ['marketValue', 'market', 'value'],
    minFallbackValue: 0,
  })
}

function isIntradayHolding(holding = {}) {
  const raw = [
    holding?.type,
    holding?.kind,
    holding?.strategy,
    holding?.tradeStyle,
    holding?.holdingPeriod,
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' ')

  return Boolean(holding?.isIntraday || holding?.dayTrade || /當沖|day\s*trade/i.test(raw))
}

function compareMetricDesc(left, right) {
  const leftPct = left?.metric?.pct
  const rightPct = right?.metric?.pct
  const leftHasPct = Number.isFinite(leftPct)
  const rightHasPct = Number.isFinite(rightPct)
  if (leftHasPct && rightHasPct && leftPct !== rightPct) return rightPct - leftPct
  if (leftHasPct !== rightHasPct) return leftHasPct ? -1 : 1

  const leftPnl = left?.metric?.pnl
  const rightPnl = right?.metric?.pnl
  const leftHasPnl = Number.isFinite(leftPnl)
  const rightHasPnl = Number.isFinite(rightPnl)
  if (leftHasPnl && rightHasPnl && leftPnl !== rightPnl) return rightPnl - leftPnl
  if (leftHasPnl !== rightHasPnl) return leftHasPnl ? -1 : 1

  return String(left?.code || '').localeCompare(String(right?.code || ''), 'zh-Hant')
}

/**
 * Resolve the metric shown on v2 holdings glance surfaces.
 *
 * Daily mode only trusts row-level `dailyReport.changes[]` values. Missing
 * `todayPnl` stays null instead of being coerced to 0, so the header total can
 * honestly match the visible row sum.
 */
export function resolveHoldingGlanceMetric(
  holding = {},
  dailyReport = null,
  metricMode = 'cumulative',
  options = null
) {
  const mode = isDailyMode(metricMode)
    ? HOLDINGS_GLANCE_METRIC_MODES.TODAY
    : HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE
  const effectiveHolding = applyCurrentDayQuoteToHolding(holding)
  const code = normalizeHoldingCode(effectiveHolding?.code)

  // C1 (ROOT-A consumer honesty): a missing-price holding is normalized to
  // price=0 / value=0 / pnl=-cost / pct=-100. This resolver is the single chokepoint
  // feeding the table P&L hero, SpectrumView, and AgateView — surface it as missing here
  // (null metric + hasData=false) so none of them render a fabricated total wipeout.
  // (The resolver contract for resolveHoldingPrice itself is intentionally unchanged.)
  if (isMissingPriceLike(effectiveHolding)) {
    return {
      mode,
      code,
      marketValue: null,
      pnl: null,
      pct: null,
      hasPnl: false,
      hasPct: false,
      hasData: false,
      source: 'missing',
    }
  }

  const marketValue = resolveHoldingMarketValue(effectiveHolding)

  if (mode === HOLDINGS_GLANCE_METRIC_MODES.TODAY) {
    const hasPreMatched = Boolean(
      options && Object.prototype.hasOwnProperty.call(options, 'dailyChange')
    )
    const dailyChange = hasPreMatched
      ? options.dailyChange
      : (pairDailyChanges([effectiveHolding], dailyReport?.changes).paired[0]?.change ?? null)
    const canUseHoldingFallback = !hasDailyChangeRows(dailyReport)
    const storedPnl =
      pickNullableNumber(dailyChange, ['todayPnl', 'dayPnl', 'dailyPnl', 'pnlToday']) ??
      (canUseHoldingFallback
        ? pickNullableNumber(effectiveHolding, ['todayPnl', 'dayPnl', 'dailyPnl', 'pnlToday'])
        : null)
    const pnl =
      dailyChange != null
        ? resolveRowExactTodayPnl(dailyChange, {
            storedTodayPnl: storedPnl,
          })
        : canUseHoldingFallback
          ? resolveRowExactTodayPnl(effectiveHolding, {
              storedTodayPnl: storedPnl,
            })
          : null
    const pct =
      pickNullableNumber(dailyChange, ['changePct', 'todayPct', 'dailyPct']) ??
      (canUseHoldingFallback
        ? pickNullableNumber(effectiveHolding, ['todayPct', 'dailyPct', 'changePct'])
        : null)

    return {
      mode,
      code,
      marketValue,
      pnl,
      pct,
      hasPnl: pnl != null,
      hasPct: pct != null,
      hasData: pnl != null || pct != null,
      source: dailyChange
        ? 'dailyReport.changes'
        : pnl != null || pct != null
          ? 'holdings'
          : 'missing',
    }
  }

  const pnl = getHoldingUnrealizedPnl(effectiveHolding)
  const pct = getHoldingReturnPct(effectiveHolding)

  return {
    mode,
    code,
    marketValue,
    pnl,
    pct,
    hasPnl: Number.isFinite(pnl),
    hasPct: Number.isFinite(pct),
    hasData: Number.isFinite(pnl) || Number.isFinite(pct),
    source: 'holdings',
  }
}

export function resolveChampionHolding(
  holdings = [],
  metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE,
  dailyReport = null
) {
  const rows = buildHoldingGlanceRows({ holdings, dailyReport, metricMode }).filter(
    (row) =>
      Number.isFinite(row.metric.pnl) && (isDailyMode(metricMode) || hasDayQuote(row.holding))
  )

  if (rows.length === 0) return null
  return rows.reduce((best, row) => (row.metric.pnl > best.metric.pnl ? row : best), rows[0])
    .holding
}

// G2: the header's "已觸發停損" determination must match the card 停損 tag. Both now flow
// through the shared stop-loss contract so a pct<=-12 holding (or a cut/danger signal) lights
// up the header AND the card, never one without the other (dogfood F2).
export function resolveDangerHolding(holdings = []) {
  return (
    (Array.isArray(holdings) ? holdings : []).find((holding) => isStopLossTriggered(holding)) ||
    null
  )
}

// The count backs an accurate header sentence: 0 → 還沒觸發, 1 → 只有 X, N → N 檔.
export function collectDangerHoldings(holdings = []) {
  return collectStopLossTriggered(holdings)
}

/**
 * Single canonical win/loss/flat/uncomputed classifier for a holding row.
 * Projects onto active same-day quote first (`applyCurrentDayQuoteToHolding`), then excludes
 * invalid-qty, missing-price, and (in cumulative mode) stale-quote rows so `countWinsLosses`,
 * `summarizeHoldingsGlance`, `holdingsFilters`, and `HoldingsAggregateOnlyPanel` all share
 * one win/loss rule. In `today` mode, all four surfaces follow the already-selected daily report.
 *
 * @param {any} holding
 * @param {{
 *   metricMode?: string,
 *   dailyReport?: Record<string, any> | null,
 *   dailyChange?: Record<string, any> | null,
 *   pnl?: number | null,
 *   hasExplicitPnl?: boolean,
 * }} [options]
 * @returns {'win' | 'loss' | 'flat' | 'uncomputed'}
 */
export function classifyHoldingWinLoss(holding, options = {}) {
  const effectiveHolding = applyCurrentDayQuoteToHolding(holding)
  const metricMode = options?.metricMode ?? HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE
  const dailyMode = isDailyMode(metricMode)
  if (
    isInvalidQtyLike(effectiveHolding) ||
    isMissingPriceLike(effectiveHolding) ||
    (!dailyMode && !hasDayQuote(effectiveHolding))
  ) {
    return 'uncomputed'
  }
  let resolvedPnl
  if (options?.hasExplicitPnl) {
    resolvedPnl = parseFormattedNumber(options.pnl)
  } else {
    const metricOptions = Object.prototype.hasOwnProperty.call(options, 'dailyChange')
      ? { dailyChange: options.dailyChange }
      : null
    const metric = resolveHoldingGlanceMetric(
      effectiveHolding,
      options?.dailyReport ?? null,
      metricMode,
      metricOptions
    )
    resolvedPnl = parseFormattedNumber(metric?.pnl)
  }
  if (resolvedPnl == null) return 'uncomputed'
  if (resolvedPnl > 0) return 'win'
  if (resolvedPnl < 0) return 'loss'
  return 'flat'
}

export function countWinsLosses(
  holdings = [],
  metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE,
  dailyReport = null
) {
  const counts = { wins: 0, losses: 0 }
  const safeHoldings = Array.isArray(holdings) ? holdings : []
  const dailyMode = isDailyMode(metricMode)
  const pairedChanges = dailyMode
    ? pairDailyChanges(safeHoldings, dailyReport?.changes).paired
    : null
  for (let i = 0; i < safeHoldings.length; i += 1) {
    const outcome = classifyHoldingWinLoss(safeHoldings[i], {
      metricMode,
      dailyReport,
      ...(pairedChanges ? { dailyChange: pairedChanges[i]?.change ?? null } : {}),
    })
    if (outcome === 'win') counts.wins += 1
    else if (outcome === 'loss') counts.losses += 1
  }
  return counts
}

function buildHoldingGlanceEntries({
  holdings = [],
  dailyReport = null,
  metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE,
  portfolioTotalValue = null,
  dossierByCode = new Map(),
} = {}) {
  const safeHoldings = Array.isArray(holdings) ? holdings : []
  const rawTotal = toNullableNumber(portfolioTotalValue)
  const totalValue =
    rawTotal != null && rawTotal > 0
      ? rawTotal
      : safeHoldings.reduce(
          (sum, holding) => sum + getHoldingMarketValue(applyCurrentDayQuoteToHolding(holding)),
          0
        )
  const dailyMode = isDailyMode(metricMode)
  const pairedChanges = dailyMode
    ? pairDailyChanges(safeHoldings, dailyReport?.changes).paired
    : null

  return safeHoldings
    .map((holding, index) => {
      const code = normalizeHoldingCode(holding?.code)
      const dossier = dossierByCode instanceof Map ? dossierByCode.get(code) || null : null
      const dailyChange = pairedChanges ? (pairedChanges[index]?.change ?? null) : null
      const metric = resolveHoldingGlanceMetric(
        holding,
        dailyReport,
        metricMode,
        pairedChanges ? { dailyChange } : null
      )
      const marketValue = metric.marketValue
      const weightPct = totalValue > 0 && marketValue > 0 ? (marketValue / totalValue) * 100 : 0

      return {
        dailyChange,
        row: {
          holding,
          dossier,
          code,
          name:
            String(holding?.name || dossier?.name || dossier?.displayName || code).trim() || code,
          market: String(holding?.market || dossier?.market || holding?.exchange || 'TW').trim(),
          industry:
            holding?.industry ||
            holding?.sector ||
            dossier?.industry ||
            dossier?.sector ||
            dossier?.stockMeta?.industry ||
            '未分類',
          metric,
          marketValue,
          weightPct,
          intraday: isIntradayHolding(holding),
        },
      }
    })
    .sort((left, right) => compareMetricDesc(left.row, right.row))
}

export function buildHoldingGlanceRows(options = {}) {
  return buildHoldingGlanceEntries(options).map((entry) => entry.row)
}

export function summarizeHoldingsGlance(
  holdings = [],
  dailyReport = null,
  metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE
) {
  const entries = buildHoldingGlanceEntries({ holdings, dailyReport, metricMode })
  const rows = entries.map((entry) => entry.row)
  const dailyMode = isDailyMode(metricMode)
  const counts = { ...EMPTY_COUNTS }
  let netPnl = 0
  let hasAnyPnl = false
  let coveredCount = 0
  let expectedCount = 0

  // Daily rows already carry their own session; a cumulative row needs a quote for the day.
  const counted = dailyMode ? rows : rows.filter((row) => hasDayQuote(row.holding))
  for (const row of counted) {
    if (row.intraday) {
      counts.當沖 += 1
    } else if (Number(row.metric.pnl) > 0) {
      counts.順風 += 1
    } else if (Number(row.metric.pnl) < 0) {
      counts.逆風 += 1
    }

    if (row.metric.hasPnl && Number.isFinite(row.metric.pnl)) {
      netPnl += row.metric.pnl
      hasAnyPnl = true
    }
  }

  for (const entry of entries) {
    const { row, dailyChange } = entry
    const expectsPnl = dailyMode ? expectsTodayPnl(row.holding, dailyChange) : true
    if (expectsPnl) {
      expectedCount += 1
      if (row.metric.hasPnl && Number.isFinite(row.metric.pnl)) coveredCount += 1
    }
  }

  // The cumulative total must match the header and the dashboard: only holdings quoted for the day.
  const valuation = summarizeDayValuation(holdings)
  if (!dailyMode) {
    netPnl = valuation.totalPnl ?? 0
    hasAnyPnl = rows.length > 0 && valuation.totalPnl != null
  }

  const isFullyCovered = expectedCount > 0 && coveredCount === expectedCount
  const missingPriceCount = rows.filter((row) =>
    isMissingPriceLike(applyCurrentDayQuoteToHolding(row.holding))
  ).length
  let wins = 0
  let losses = 0
  for (const row of rows) {
    const outcome = classifyHoldingWinLoss(row.holding, {
      metricMode,
      pnl: row.metric.pnl,
      hasExplicitPnl: true,
    })
    if (outcome === 'win') wins += 1
    else if (outcome === 'loss') losses += 1
  }

  return {
    counts,
    wins,
    losses,
    dangerHolding: resolveDangerHolding(holdings),
    netPnl: hasAnyPnl ? netPnl : null,
    hasAnyPnl,
    coveredCount,
    expectedCount,
    missingCount: Math.max(0, expectedCount - coveredCount),
    missingPriceCount,
    missingCostCount: dailyMode ? 0 : valuation.missingCostCount,
    missingCostHoldings: dailyMode ? [] : valuation.missingCostHoldings,
    invalidQtyCount: valuation.invalidQtyCount || 0,
    invalidQtyHoldings: valuation.invalidQtyHoldings || [],
    hasIncompletePnl: dailyMode ? valuation.invalidQtyCount > 0 : valuation.hasIncompletePnl,
    isFullyCovered,
    quoteCoverage: dailyMode
      ? { coveredCount, expectedCount, day: null }
      : {
          coveredCount: valuation.quotedCount,
          expectedCount: valuation.quotableCount,
          day: valuation.day,
        },
    totalCount: rows.length,
    metricMode: rows[0]?.metric?.mode || (isDailyMode(metricMode) ? 'today' : 'cumulative'),
    headline: `${counts.順風} 順風 · ${counts.逆風} 逆風 · ${counts.當沖} 當沖`,
  }
}

export function formatSignedMoney(value) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  // 2026-06-02 W1-D-sign: 0 should display as `+$0`, matching canonical
  // formatSignedPct semantic in dailyReportHelpers.js (zero is
  // non-negative; bare `$0` without sign read as "unknown" to users).
  // Sub-1-yuan amounts keep 2dp display with sign from roundForSignedDisplay(number, 2);
  // whole-yuan amounts (>= 1 or 0) round WITH sign via roundDecimal(number, 0) first so
  // negative half-yuan totals (-1.5 -> -$1) match PDF and aggregate-only surfaces.
  const abs = Math.abs(number)
  if (abs > 0 && abs < 1) {
    const rounded = roundForSignedDisplay(number, 2) ?? 0
    const sign = rounded >= 0 ? '+' : '-'
    const formatted = abs.toLocaleString('zh-TW', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
    return `${sign}$${formatted}`
  }
  const roundedWhole = roundDecimal(number, 0) ?? 0
  const sign = roundedWhole >= 0 ? '+' : '-'
  return `${sign}$${Math.abs(roundedWhole).toLocaleString('zh-TW')}`
}

export function formatSignedPct(value) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  // 2026-06-02 W1-D-sign: match dailyReportHelpers.js `formatSignedPct`
  // (zero is non-negative). Diverging from the canonical exported one
  // would otherwise mean `holdingsGlanceMetrics.formatSignedPct(0)` =
  // `0.00%` while `dailyReportHelpers.formatSignedPct(0)` = `+0.00%`.
  const signed = roundForSignedDisplay(number, 2) ?? 0
  return `${signed >= 0 ? '+' : '-'}${Math.abs(signed).toFixed(2)}%`
}
