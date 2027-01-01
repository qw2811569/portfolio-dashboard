// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
} from '../../lib/numericUtils.js'
import {
  applyCurrentDayQuoteToHolding,
  hasDayQuote,
  isCashHolding,
  quoteDayWord,
  summarizeDayValuation,
} from '../../lib/dayValuation.js'
import { pairDailyChanges } from '../../lib/dailyPnlAggregate.js'
import {
  classifyHoldingWinLoss,
  resolveHoldingGlanceMetric,
} from '../../lib/holdingsGlanceMetrics.js'
import {
  calculateHoldingCostBasis,
  calculateUnrealizedPnlFromValueAndCost,
} from '../../lib/holdingMath.js'
import {
  aggregateHoldingMetrics,
  getHoldingDisplayMetric,
  hasMissingHoldingCost,
  isInvalidQtyLike,
  isMissingPriceLike,
  isUnpricedAggregate,
  isZeroCostHolding,
} from '../../lib/holdingDisplayMetrics.js'

function isTodayMode(metricMode) {
  return metricMode === 'today' || metricMode === 'daily'
}

/**
 * Compute portfolio-level aggregate metrics WITHOUT exposing
 * per-stock identity. B-019 (full-sweep 2026-05-25): used by
 * `<HoldingsAggregateOnlyPanel>` to render the insider-mode
 * replacement view for the holdings table.
 *
 * R2 (Codex R1 P2 #1+#2): use `toNullableNumber` so boolean inputs
 * (`qty: true`) reject to null instead of coercing to 1, and so an
 * explicit `value: 0` is preserved (not overwritten by `qty * price`
 * fallback) — pre-R2 either path would silently fabricate aggregate
 * value from corrupted/legitimate-zero inputs.
 *
 * @param {Array<{ qty?: number, cost?: number, price?: number, value?: number, pnl?: number }>} holdings
 * @param {{ dailyReport?: Record<string, any> | null, metricMode?: string }} [options]
 * @returns {{
 *   holdingCount: number,
 *   totalValue: number,
 *   totalCost: number,
 *   totalPnl: number | null,
 *   totalReturnPct: number | null,
 *   missingPriceCount: number,
 *   missingCostCount: number,
 *   dualMissingCount: number,
 *   invalidQtyCount: number,
 *   zeroCostCount: number,
 *   pricedValue: number,
 *   profitableCount: number,
 *   losingCount: number,
 *   flatCount: number,
 *   uncomputedCount: number,
 * }}
 */
export function computeHoldingsAggregate(holdings, options = {}) {
  const safeHoldings = Array.isArray(holdings) ? holdings.filter(Boolean) : []
  const metricMode = options?.metricMode || 'cumulative'
  const useTodayMetrics = isTodayMode(metricMode)
  const dailyReport = options?.dailyReport || null
  const pairedDailyChanges = useTodayMetrics
    ? pairDailyChanges(safeHoldings, dailyReport?.changes).paired
    : null
  let totalValue = 0
  let totalCost = 0
  let totalPnl = 0
  const cumulativeReturnRows = []
  let pricedValue = 0
  let missingPriceCount = 0
  let missingCostCount = 0
  let dualMissingCount = 0
  let invalidQtyCount = 0
  let zeroCostCount = 0
  let todayRetPnlSum = 0
  let todayPriorValueSum = 0
  let hasAnyPnl = false
  let profitableCount = 0
  let losingCount = 0
  let flatCount = 0
  let uncomputedCount = 0
  let quotedCount = 0
  for (let holdingIndex = 0; holdingIndex < safeHoldings.length; holdingIndex += 1) {
    const h0 = safeHoldings[holdingIndex]
    if (isInvalidQtyLike(h0)) {
      invalidQtyCount += 1
      uncomputedCount += 1
      if (!useTodayMetrics) cumulativeReturnRows.push(h0)
      continue
    }
    const effectiveHolding = applyCurrentDayQuoteToHolding(h0)
    const qty = parseFormattedNumber(h0?.qty) ?? 0
    const rawCost = parseFormattedNumber(effectiveHolding?.cost)
    const cost = rawCost ?? 0
    const price = parseFormattedNumber(h0?.price) ?? 0
    const effectivePrice = parseFormattedNumber(effectiveHolding?.price)
    const hasPriceAndQty =
      effectivePrice != null && effectivePrice > 0 && parseFormattedNumber(h0?.qty) != null
    const value = parseFormattedNumber(effectiveHolding?.value)
    const pnl = parseFormattedNumber(effectiveHolding?.pnl)
    const displayMetric = getHoldingDisplayMetric(effectiveHolding)
    const resolvedValue = displayMetric.value
    const resolvedCost = calculateHoldingCostBasis(cost, qty)
    const metric = useTodayMetrics
      ? resolveHoldingGlanceMetric(effectiveHolding, dailyReport, 'today', {
          dailyChange: pairedDailyChanges
            ? (pairedDailyChanges[holdingIndex]?.change ?? null)
            : null,
        })
      : resolveHoldingGlanceMetric(effectiveHolding, dailyReport, 'cumulative')
    const metricPnl = parseFormattedNumber(metric?.pnl)
    const metricPct = parseFormattedNumber(metric?.pct)
    // C1 / SWEEP-41: a missing-price holding's stored pnl is a fabricated -cost; exclude it from
    // the aggregate P&L tally (honest metric is null). Use the canonical isMissingPriceLike (also
    // catches structural qty>0/price<=0), consistent with aggregateHoldingMetrics/PDF/report.
    // A price from an earlier session is not today's price either: count it, do not add it up.
    const missing = isMissingPriceLike(effectiveHolding) || !hasDayQuote(effectiveHolding)
    // Daily P&L does not need cost. Cumulative P&L does, so only that mode excludes missing-cost.
    const missingCost = !useTodayMetrics && hasMissingHoldingCost(effectiveHolding)
    // SWEEP-44: a priced holding with a non-positive cost basis (gifted/配股) has market value +
    // $P&L but an UNDEFINED return — exclude it from the return basis (mirror of the missing-price
    // exclusion), while keeping its value/$P&L in the honest dollar tallies.
    const zeroCost = !missing && !missingCost && isZeroCostHolding(effectiveHolding)
    if (missing) {
      missingPriceCount += 1
      if (missingCost) {
        missingCostCount += 1
        dualMissingCount += 1
      }
    } else if (missingCost) {
      if (resolvedValue != null) pricedValue += resolvedValue
      missingCostCount += 1
    } else if (zeroCost) {
      // SWEEP-44: exclude a zero-cost row from the return denominator entirely. cost 0 adds 0, but a
      // NEGATIVE-cost corruption (which isZeroCostHolding also treats as zero-cost) has a negative
      // resolvedCost that would shrink totalCost and re-inflate the return — so skip it here, not
      // just rely on "0 adds nothing". Its value/$P&L are still counted in the dollar tallies below.
      if (resolvedValue != null) pricedValue += resolvedValue
      zeroCostCount += 1
    } else {
      if (resolvedValue != null) pricedValue += resolvedValue
      // SWEEP-43: the cumulative return denominator must EXCLUDE a missing holding's cost — its
      // P&L is already excluded (resolvedPnl null below), so adding its cost here diluted
      // (totalPnl_priced / totalCost_all) into a self-contradictory 報酬率 sitting next to a
      // 市值/損益 that cover only the priced subset. Mirrors canonical aggregateHoldingMetrics
      // (costBasis skips missing). totalCost is denominator-only (not displayed) → pure fix.
      totalCost += resolvedCost
    }
    const resolvedPnl = useTodayMetrics
      ? metricPnl
      : missing || missingCost
        ? null
        : hasPriceAndQty
          ? displayMetric.pnl
          : pnl != null
            ? displayMetric.pnl
            : value != null
              ? calculateUnrealizedPnlFromValueAndCost(resolvedValue, resolvedCost)
              : displayMetric.pnl
    if (!missing && resolvedValue != null) totalValue += resolvedValue
    if (!missing && !isCashHolding(effectiveHolding)) quotedCount += 1
    if (resolvedPnl != null) {
      totalPnl += resolvedPnl
      hasAnyPnl = true
    }
    const outcome = classifyHoldingWinLoss(effectiveHolding, {
      metricMode,
      pnl: resolvedPnl,
      hasExplicitPnl: true,
    })
    if (outcome === 'win') profitableCount += 1
    else if (outcome === 'loss') losingCount += 1
    else if (outcome === 'flat') flatCount += 1
    else uncomputedCount += 1
    if (!useTodayMetrics) {
      if (missing) {
        cumulativeReturnRows.push({
          ...effectiveHolding,
          price: null,
          integrityIssue: 'missing-price',
        })
      } else if (missingCost) {
        cumulativeReturnRows.push(effectiveHolding)
      } else if (!hasPriceAndQty && value != null && pnl == null) {
        cumulativeReturnRows.push({ ...effectiveHolding, pnl: resolvedPnl })
      } else {
        cumulativeReturnRows.push(effectiveHolding)
      }
    }
    if (
      useTodayMetrics &&
      metricPnl != null &&
      metricPct != null &&
      resolvedValue != null &&
      resolvedValue > 0
    ) {
      todayRetPnlSum += metricPnl
      todayPriorValueSum += resolvedValue - metricPnl
    }
    void price
  }
  // Same rule as dayValuation.js: cash alone does not make an unknown P&L 0.
  const nothingQuoted = missingPriceCount > 0 && quotedCount === 0
  const hasDayQuoteRows = safeHoldings.some((row) => Boolean(row?.dayQuote))
  const dayValuationRetPct =
    useTodayMetrics && hasDayQuoteRows
      ? summarizeDayValuation(safeHoldings).today.todayRetPct
      : null
  const cumulativeAggregate = useTodayMetrics ? null : aggregateHoldingMetrics(cumulativeReturnRows)
  const totalReturnPct = useTodayMetrics
    ? (dayValuationRetPct ??
      (todayPriorValueSum > 0
        ? (todayRetPnlSum / todayPriorValueSum) * 100
        : // SWEEP-45: when no row carries a today % (metricPct), the today return is
          // UNKNOWN → null. The old `totalPnl / totalValue` fallback was scope-mismatched (totalPnl only
          // summed rows with a today P&L, totalValue summed ALL priced rows) → a diluted fake today %.
          null))
    : (cumulativeAggregate?.retPct ?? null)
  return {
    holdingCount: safeHoldings.length,
    totalValue,
    totalCost,
    totalPnl: useTodayMetrics
      ? hasAnyPnl
        ? totalPnl
        : null
      : !nothingQuoted && (hasAnyPnl || (missingCostCount === 0 && invalidQtyCount === 0))
        ? totalPnl
        : null,
    totalReturnPct: useTodayMetrics ? totalReturnPct : nothingQuoted ? null : totalReturnPct,
    missingPriceCount,
    missingCostCount,
    dualMissingCount,
    invalidQtyCount,
    zeroCostCount,
    pricedValue,
    profitableCount,
    losingCount,
    flatCount,
    uncomputedCount,
  }
}

function formatCurrency(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = roundDecimal(value, 0) ?? 0
  return `$${Math.abs(rounded).toLocaleString()}`
}

function formatSignedCurrency(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = roundDecimal(value, 0) ?? 0
  if (rounded === 0) return '$0'
  return `${rounded > 0 ? '+' : '−'}$${Math.abs(rounded).toLocaleString()}`
}

function formatSignedPct(value) {
  // Round before choosing the sign so a fractionally-negative pct that rounds to 0.0 renders the unsigned
  // "0.0%", not a misleading "−0.0%" (SCAN-R4 signed-zero root cause). Exact-zero convention here is the
  // unsigned "0.0%" (kept).
  const rounded = roundForSignedDisplay(value, 1)
  if (rounded == null) return '—'
  if (rounded === 0) return '0.0%'
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}%`
}

/**
 * Insider-mode replacement for the holdings table rows.
 *
 * Renders aggregate-only metrics (total value / total P&L / return %
 * / holding count / profitable-vs-losing tally) AND a soft compliance
 * note explaining why per-stock rows are hidden. NO per-stock code /
 * name / target / valuation is exposed by this component, by design.
 *
 * @param {{
 *   holdings: Array<unknown>,
 *   dailyReport?: Record<string, any> | null,
 *   metricMode?: string,
 *   portfolioLabel?: string,
 * }} props
 */
export function HoldingsAggregateOnlyPanel({
  holdings = [],
  dailyReport = null,
  metricMode = 'cumulative',
  portfolioLabel = '',
}) {
  const useTodayMetrics = isTodayMode(metricMode)
  const aggregate = computeHoldingsAggregate(
    /** @type {Array<{ qty?: number, cost?: number, price?: number, value?: number, pnl?: number }>} */ (
      holdings
    ),
    { dailyReport, metricMode }
  )
  const labelSuffix = portfolioLabel ? `${portfolioLabel} 組合` : '組合'
  const noteCopy = `${labelSuffix}先保守看，我只列總體狀態，不把語氣往個股建議延伸。`
  const modeLabel = !useTodayMetrics
    ? '累積'
    : aggregate.totalPnl == null
      ? '本日'
      : quoteDayWord(dailyReport?.marketDate || dailyReport?.date, '本日')
  const allInvalidQty =
    aggregate.holdingCount > 0 && aggregate.invalidQtyCount === aggregate.holdingCount
  const allMissingOrInvalid =
    aggregate.holdingCount > 0 &&
    aggregate.missingPriceCount > 0 &&
    aggregate.invalidQtyCount > 0 &&
    aggregate.missingPriceCount + aggregate.invalidQtyCount === aggregate.holdingCount
  const hideAggregateNumbers =
    isUnpricedAggregate(aggregate) || allInvalidQty || allMissingOrInvalid
  const hidePnlNumbers = useTodayMetrics
    ? allInvalidQty || aggregate.totalPnl == null
    : hideAggregateNumbers
  const hideReturnNumbers = useTodayMetrics
    ? allInvalidQty || aggregate.totalReturnPct == null
    : hideAggregateNumbers
  const tallyText = allInvalidQty
    ? `${aggregate.holdingCount} 檔部位 · 全部股數讀不到，賺虧分布無法計算`
    : allMissingOrInvalid
      ? `${aggregate.holdingCount} 檔部位 · ${aggregate.missingPriceCount} 檔沒有當天報價、${aggregate.invalidQtyCount} 檔股數讀不到，賺虧分布無法計算`
      : isUnpricedAggregate(aggregate) && !(useTodayMetrics && aggregate.totalPnl != null)
        ? `${aggregate.holdingCount} 檔部位 · 全部沒有當天報價，賺虧分布無法計算${aggregate.missingCostCount > 0 ? ` · ${aggregate.missingCostCount} 檔也缺成本` : ''}`
        : aggregate.uncomputedCount === 0
          ? `${aggregate.holdingCount} 檔部位 · ${aggregate.profitableCount} 檔賺、${aggregate.losingCount} 檔虧、${aggregate.flatCount} 檔持平`
          : `${aggregate.holdingCount} 檔部位 · ${[
              `${aggregate.profitableCount} 檔賺`,
              `${aggregate.losingCount} 檔虧`,
              ...(aggregate.flatCount > 0 ? [`${aggregate.flatCount} 檔持平`] : []),
              `${aggregate.uncomputedCount} 檔沒算進來`,
            ].join(
              '、'
            )}${aggregate.missingPriceCount > 0 ? ` · ${aggregate.missingPriceCount} 檔沒有當天報價` : ''}${aggregate.missingCostCount > 0 ? ` · ${aggregate.missingCostCount} 檔缺成本` : ''}`
  return h(
    'div',
    {
      'data-testid': 'holdings-aggregate-only-panel',
      role: 'region',
      'aria-label': '組合層級概覽',
    },
    h(
      Card,
      {
        style: {
          background: 'transparent',
          padding: 24,
          borderLeft: `3px solid ${alpha(C.amber, '40')}`,
        },
      },
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=caps label inline (mirrors `lbl` token from theme)
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=caps label letter-spacing inline
            letterSpacing: '0.06em',
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=caps label weight inline
            fontWeight: 600,
            marginBottom: 12,
          },
        },
        `保守模式 · ${modeLabel}組合層級`
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: 16,
            marginBottom: 16,
          },
        },
        [
          {
            label: '部位數',
            value: String(aggregate.holdingCount),
            testId: 'aggregate-holding-count',
          },
          {
            // SWEEP-41: all-unpriced portfolio — 市值／損益／報酬 are unknown, not 0. Show —.
            label: '組合市值',
            value: hideAggregateNumbers ? '—' : formatCurrency(aggregate.totalValue),
            testId: 'aggregate-total-value',
          },
          {
            label: `${modeLabel}損益`,
            value:
              hidePnlNumbers || aggregate.totalPnl == null
                ? '—'
                : formatSignedCurrency(aggregate.totalPnl),
            testId: 'aggregate-total-pnl',
            color:
              hidePnlNumbers || aggregate.totalPnl == null
                ? C.textMute
                : aggregate.totalPnl > 0
                  ? C.up
                  : aggregate.totalPnl < 0
                    ? C.down
                    : C.text,
          },
          {
            label: '報酬率',
            value: hideReturnNumbers ? '—' : formatSignedPct(aggregate.totalReturnPct),
            testId: 'aggregate-return-pct',
            color:
              hideReturnNumbers || aggregate.totalReturnPct == null
                ? C.textMute
                : aggregate.totalReturnPct > 0
                  ? C.up
                  : aggregate.totalReturnPct < 0
                    ? C.down
                    : C.text,
          },
        ].map((cell) =>
          h(
            'div',
            { key: cell.testId },
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  marginBottom: 4,
                },
              },
              cell.label
            ),
            h(
              'div',
              {
                'data-testid': cell.testId,
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 20,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                  color: cell.color || C.text,
                },
              },
              cell.value
            )
          )
        )
      ),
      // Profitable / losing tally — aggregate counts only, no codes
      // or names. Gated to render only when meaningful (≥1 position).
      aggregate.holdingCount > 0 &&
        h(
          'div',
          {
            'data-testid': 'aggregate-tally',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=insider tally body inline
              fontSize: 12,
              color: C.textSec,
              marginBottom: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=insider tally lineHeight inline
              lineHeight: 1.6,
            },
          },
          tallyText
        ),
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=insider note body inline
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-019 reason=insider note lineHeight inline
            lineHeight: 1.7,
          },
        },
        noteCopy
      )
    )
  )
}

export default HoldingsAggregateOnlyPanel
