// @ts-check
import { createElement as h } from 'react'
import { formatLeftOutNote, formatQuoteCoverage } from '../../lib/dayValuation.js'
import { C } from '../../theme.js'
import { AsOfLabel } from './AsOfLabel.jsx'

/**
 * How many holdings a total covers, and for which day:
 * 「17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面」.
 *
 * @param {{
 *   coveredCount?: number | null,
 *   expectedCount?: number | null,
 *   resolvedTradingDay?: unknown,
 *   isFallback?: boolean,
 *   isIntraday?: boolean,
 *   testId?: string,
 *   style?: import('react').CSSProperties,
 * }} props
 */
export function QuoteCoverageLine({
  coveredCount,
  expectedCount,
  resolvedTradingDay = null,
  isFallback = false,
  isIntraday = false,
  testId = 'quote-coverage',
  style = {},
}) {
  const coverage = formatQuoteCoverage(coveredCount, expectedCount)
  if (!coverage) return null
  const leftOut = formatLeftOutNote((expectedCount ?? 0) - (coveredCount ?? 0))
  return h(
    'div',
    { 'data-testid': testId, className: 'text-xs', style: { color: C.textSec, ...style } },
    coverage,
    resolvedTradingDay ? ' · ' : null,
    h(AsOfLabel, { resolvedTradingDay, isFallback }),
    resolvedTradingDay && isIntraday ? ' 盤中' : null,
    leftOut ? ` · ${leftOut}` : null
  )
}
