// @ts-check
import { resolveOperationalTarget } from '../../lib/targetConsensus.js'
import {
  formatStatisticNumber,
  formatTargetReportDay,
  readTargetEligibility,
  resolveTargetPriceAsOf,
  targetConsensusLabel,
} from '../../lib/targetEligibility.js'
import { TargetReferenceRows } from './HoldingDrillPane.jsx'
import { renderTextWithNoWrapDates } from '../common/targetDateFormat.jsx'
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { useHoldingValuation } from '../../hooks/useHoldingValuation.js'
import { useHolding52wRange } from '../../hooks/useHolding52wRange.js'
import { useHoldingFinancials } from '../../hooks/useHoldingFinancials.js'
import { useHoldingShareholding } from '../../hooks/useHoldingShareholding.js'
import { computeEpsTTM } from '../../lib/dataAdapters/finmindValuationAdapter.js'
import { computeHistoricalPerBand } from '../../lib/valuationEngine.js'
import { IndustryNewsCard } from './IndustryNewsCard.jsx'
import { PricePositionBar } from './PricePositionBar.jsx'
import ValuationNumberLine from './ValuationNumberLine.jsx'
import { buildIndustryNewsItemsFromNewsEvents } from '../../lib/holdingIndustryNews.js'
import {
  buildAnchoredValuationBands,
  buildShareholdingFlow,
} from '../../lib/holdingDetailDossier.js'
import { firstFiniteNumber } from '../../lib/numberSelection.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'
import { INSTITUTIONAL_WINDOW_DAYS } from '../../lib/institutionalUnits.js'
import { sanitizeHref } from '../../lib/safeHref.js'
import { isMissingPriceLike } from '../../lib/holdingDisplayMetrics.js'
import {
  calculateHoldingCostBasis,
  roundReturnPctForDisplay,
  calculateHoldingMarketValue,
  calculateReturnPctFromPnlAndCost,
  calculateUnrealizedPnlFromValueAndCost,
} from '../../lib/holdingMath.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { hasDayQuote } from '../../lib/dayValuation.js'
import { formatAsOfMonthDay, formatStalePriceSuffix } from '../../lib/asOfPresentation.js'
import { AccuracyGateBlock } from '../common'
import { AsOfLabel } from '../common/AsOfLabel.jsx'
import { lockBodyScroll, unlockBodyScroll } from '../common/AppOverlay.jsx'
import { resolveDetailSummaryAccuracyGate } from '../../lib/accuracyGateUi.js'
import {
  parseFlexibleDate,
  calendarDaysBetween,
  normalizeTradingDayKey,
} from '../../lib/datetime.js'

/**
 * @typedef {{ [key: string]: unknown }} UnknownRecord
 */

/**
 * @typedef {object} HoldingValuation
 * @property {number | string | null | undefined} [currentPrice]
 * @property {number | string | null | undefined} [targetPrice]
 * @property {number | string | null | undefined} [dividendYield]
 * @property {number | string | null | undefined} [coverageCount]
 */

/**
 * @typedef {object} HoldingFlow
 * @property {number | null | undefined} [total5d]
 * @property {string | null | undefined} [lastUpdated]
 * @property {Array<unknown>} [series]
 * @property {number | null | undefined} [windowDays]
 * @property {number | null | undefined} [presentDays]
 * @property {string[]} [missingDates]
 */

/**
 * @typedef {object} HoldingShareholdingFlow
 * @property {string | null | undefined} [lastUpdated]
 * @property {number | null | undefined} [currentForeignRatio]
 * @property {number | null | undefined} [deltaForeignRatio5d]
 * @property {number | null | undefined} [upperLimitRatio]
 * @property {number | null | undefined} [proximity]
 * @property {Array<unknown>} [series]
 */

/**
 * @typedef {object} HoldingPosition
 * @property {number | string | null | undefined} [qty]
 * @property {number | string | null | undefined} [shares]
 * @property {number | string | null | undefined} [quantity]
 * @property {number | string | null | undefined} [cost]
 * @property {number | string | null | undefined} [avgCost]
 * @property {number | string | null | undefined} [averageCost]
 * @property {number | string | null | undefined} [price]
 * @property {number | string | null | undefined} [currentPrice]
 * @property {number | string | null | undefined} [lastPrice]
 * @property {number | string | null | undefined} [value]
 * @property {number | string | null | undefined} [marketValue]
 * @property {number | string | null | undefined} [market]
 * @property {number | string | null | undefined} [totalValue]
 * @property {number | string | null | undefined} [totalCost]
 * @property {number | string | null | undefined} [costBasis]
 * @property {number | string | null | undefined} [bookValue]
 * @property {number | string | null | undefined} [pnl]
 * @property {number | string | null | undefined} [unrealizedPnl]
 * @property {number | string | null | undefined} [totalPnl]
 * @property {number | string | null | undefined} [pct]
 * @property {number | string | null | undefined} [pnlPct]
 * @property {number | string | null | undefined} [returnPct]
 * @property {number | string | null | undefined} [retPct]
 * @property {number | string | null | undefined} [portfolioTotalValue]
 * @property {number | string | null | undefined} [weightPct]
 * @property {number | string | null | undefined} [portfolioWeight]
 * @property {number | string | null | undefined} [weight]
 * @property {string | number | null | undefined} [kind]
 * @property {string | number | null | undefined} [type]
 * @property {string | number | null | undefined} [industry]
 * @property {string | number | null | undefined} [date]
 * @property {string | number | null | undefined} [tradeDate]
 * @property {string | number | null | undefined} [asOf]
 * @property {string | number | null | undefined} [lastUpdated]
 * @property {number | string | null | undefined} [targetPrice]
 *   User-entered manual target price (from `holdings[].targetPrice`). The
 *   dossier builder at `src/lib/holdingDetailDossier.js:68-76` spreads the
 *   holding into `position`, so the manual target is available here.
 *   Phase 6.4 R7 surfaces it through `resolveDrawerTargetPrice` so the
 *   drawer doesn't ignore user manual targets when broker consensus exists
 *   (matches the row's R6 priority — manual ranks first across both surfaces).
 */

/**
 * @typedef {object} HoldingDetail
 * @property {any} [targetDossier]
 * @property {string} [displayName]
 * @property {string} [name]
 * @property {string} [code]
 * @property {string | number | null | undefined} [kind]
 * @property {string | number | null | undefined} [type]
 * @property {string | number | null | undefined} [industry]
 * @property {string | number | null | undefined} [date]
 * @property {string | number | null | undefined} [asOf]
 * @property {string | number | null | undefined} [updatedAt]
 * @property {number | string | null | undefined} [currentPrice]
 * @property {number | string | null | undefined} [portfolioTotalValue]
 * @property {HoldingValuation} [valuation]
 * @property {UnknownRecord} [freshness]
 * @property {UnknownRecord} [completeness]
 * @property {{ text?: string | number | null | undefined }} [thesis]
 * @property {HoldingFlow} [institutionalFlow]
 * @property {HoldingShareholdingFlow} [shareholdingFlow]
 * @property {{ row?: Record<string, any> | null, date?: string | null, byMetric?: Record<string, any> | null, isFallback?: boolean } | null} [closeBoundarySlice]
 * @property {{ active?: Array<{ type?: string, startDate?: string, endDate?: string | null, reason?: string, daysRemaining?: number | null }> }} [risk]
 * @property {Array<{ date?: string, reportStage?: string, mention?: string }>} [recentDailyMentions]
 * @property {{ date?: string | null, headline?: string, summary?: string, sourceReportId?: string }} [latestResearchSlice]
 * @property {Array<{ type?: string, date?: string | null, label?: string, status?: string | null, source?: string | null, recordType?: string | null, link?: string | null }>} [relatedEvents]
 * @property {HoldingPosition} [position]
 */

/**
 * @typedef {object} HoldingDetailPaneProps
 * @property {string | null} [emptyCopy]
 * @property {string[] | null} [exRightsLines]
 * @property {boolean} [open]
 * @property {HoldingDetail | null} [detail]
 * @property {number | string | null | undefined} [portfolioTotalValue]
 * @property {boolean} [hasUnquotedHoldings]
 * @property {() => void} [onClose]
 * @property {boolean} [hiddenByFilters]
 * @property {() => void} [onClearFilters]
 * @property {boolean} [thesisWriteEnabled]
 * @property {(code: string) => void} [onOpenThesisEditor]
 * @property {Array<Record<string, unknown>> | null | undefined} [newsEvents]
 *   Threaded from the canonical portfolio panels context. The drawer filters
 *   by relatedStocks[].code/name to surface
 *   stock-relevant industry news via buildIndustryNewsItemsFromNewsEvents.
 * @property {Record<string, unknown> | null | undefined} [dailyReport]
 *   Latest daily report payload. The drawer reads stockBreakdownRows and
 *   analysisTrace fundamental hydration for the matching holding code.
 */

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

const EMPTY_THESIS_COPY = '還沒寫買進理由。'
const EMPTY_MENTION_COPY = '最近幾次收盤分析還沒提到這檔。'
const EMPTY_FLOW_COPY = '法人動向還在補，等齊了再給你看 5 日進出。'
const LOADING_SHAREHOLDING_COPY = '正在讀外資持股'
const ERROR_SHAREHOLDING_COPY = '外資持股沒讀到，關掉再開一次會重讀'
const EMPTY_SHAREHOLDING_COPY = '這一檔沒有外資持股資料'
const EMPTY_VALUATION_COPY =
  '估值資料尚待券商更新（衍生性商品或冷門標的常見），目前暫無券商目標 / PER 分位 / 殖利率可呈現。'

/**
 * Walk a priority array of holding position inputs (qty/cost/price/value) and return the first
 * finite value, accepting thousand-separator strings such as `"1,080"`. Non-holding financial and
 * institutional fields stay on `firstFiniteNumber` (`toNullableNumber`).
 *
 * @param {Array<unknown>} values
 * @returns {number | null}
 */
function firstFormattedPositionNumber(values) {
  for (const value of values) {
    const number = parseFormattedNumber(value)
    if (number != null) return number
  }
  return null
}

// Phase 6.4 R5: the shared first-value selectors live in numberSelection.js so
// HoldingsTable and this drawer keep the same zero-sentinel-skip semantics.

/**
 * @param {unknown} value
 * @param {{ digits?: number, fallback?: string }} [options]
 * @returns {string}
 */
function formatDrawerMoney(value, { digits = 0, fallback = '—' } = {}) {
  const number = toNullableNumber(value)
  if (number == null) return fallback
  return `$${number.toLocaleString('zh-TW', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`
}

/**
 * @param {unknown} value
 * @param {{ fallback?: string }} [options]
 * @returns {string}
 */
function formatDrawerPrice(value, { fallback = '—' } = {}) {
  const number = toNullableNumber(value)
  if (number == null) return fallback
  const digits = Math.abs(number) < 10 ? 2 : 0
  return formatDrawerMoney(number, { digits, fallback })
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDrawerSignedMoney(value) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  const signed = roundForSignedDisplay(number, 0) ?? 0
  return `${signed >= 0 ? '+' : '−'}${formatDrawerMoney(Math.abs(signed))}`
}

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string}
 */
function formatDrawerSignedPercent(value, digits = 2) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  // Sign from the display-rounded value so a fractionally-negative percent that rounds to 0 renders "+0.00%",
  // never a misleading "−0.00%" (SCAN-R4 signed-zero root cause).
  const signed = roundForSignedDisplay(number, digits) ?? 0
  return `${signed >= 0 ? '+' : '−'}${Math.abs(signed).toFixed(digits)}%`
}

function formatDrawerSignedPercentagePoints(value, digits = 2) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  const signed = roundForSignedDisplay(number, digits) ?? 0
  return `${signed >= 0 ? '+' : '−'}${Math.abs(signed).toFixed(digits)} 個百分點`
}

/**
 * @param {unknown} value
 * @param {{ digits?: number, fallback?: string }} [options]
 * @returns {string}
 */
function formatDrawerPercent(value, { digits = 2, fallback = '—' } = {}) {
  const number = toNullableNumber(value)
  if (number == null) return fallback
  return `${number.toLocaleString('zh-TW', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDrawerQuantity(value) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  return Math.round(number).toLocaleString('zh-TW')
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeWeightPercent(value) {
  const number = toNullableNumber(value)
  if (number == null) return null
  return Math.abs(number) <= 1 ? number * 100 : number
}

/**
 * @param {{ data?: HoldingValuation | null, fresh?: HoldingValuation | null } | null | undefined} valuationState
 * @returns {HoldingValuation}
 */
function resolveFreshValuationData(valuationState) {
  return valuationState?.fresh || valuationState?.data || {}
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeText(value) {
  return String(value || '').trim()
}

/**
 * @param {Array<unknown>} values
 * @returns {unknown}
 */
function firstNonEmpty(values) {
  for (const value of values) {
    if (normalizeText(value)) return value
  }
  return ''
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function formatDateLabel(value) {
  const raw = normalizeText(value)
  if (!raw) return ''
  // parseFlexibleDate builds a date-only string via `new Date(y, m-1, d)` (LOCAL midnight), so the
  // calendar day/weekday read back correct in any zone. Raw `new Date('2026-04-27')` is UTC midnight
  // → getDate()/getDay() drift a day west of UTC (a NY user saw "4/26 星期日" for a 4/27 market date).
  const parsed = parseFlexibleDate(raw)
  if (!parsed) return raw
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${month}/${day} ${WEEKDAY_LABELS[parsed.getDay()] || ''}`.trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function formatDrawerMetaDateLabel(value) {
  const raw = normalizeText(value)
  if (!raw) return ''
  // Same UTC-midnight trap as formatDateLabel — go through the TZ-safe parseFlexibleDate.
  const parsed = parseFlexibleDate(raw)
  if (!parsed) return raw
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}.${month}.${day}`
}

/**
 * @param {HoldingDetail} detail
 * @returns {string}
 */
function resolveDrawerMetaDate(detail) {
  const position = detail?.position || {}
  return formatDrawerMetaDateLabel(
    firstNonEmpty([
      position.date,
      position.tradeDate,
      position.asOf,
      position.lastUpdated,
      detail?.date,
      detail?.asOf,
      detail?.updatedAt,
      detail?.freshness?.daily,
      detail?.institutionalFlow?.lastUpdated,
      detail?.shareholdingFlow?.lastUpdated,
    ])
  )
}

/**
 * @param {HoldingDetail} detail
 * @returns {'warrant' | 'etf' | 'stock'}
 */
function resolveInstrumentKind(detail) {
  const position = detail?.position || {}
  const raw = normalizeText(
    position.kind || detail.kind || position.type || detail.type
  ).toLowerCase()
  if (raw.includes('權證') || raw === 'warrant') return 'warrant'
  if (raw.includes('etf')) return 'etf'
  return 'stock'
}

/**
 * @param {HoldingDetail} detail
 * @returns {string}
 */
function resolveInstrumentTypeLabel(detail) {
  const kind = resolveInstrumentKind(detail)
  if (kind === 'warrant') return '權證'
  if (kind === 'etf') return 'ETF'
  return '個股'
}

/**
 * @param {HoldingDetail} detail
 * @returns {string}
 */
function getInstrumentKicker(detail) {
  const position = detail?.position || {}
  const type = resolveInstrumentTypeLabel(detail)
  const industry = normalizeText(detail.industry || position.industry || type)
  return `${industry} · ${type}`
}

/**
 * @param {HoldingDetail} detail
 * @param {unknown} portfolioTotalValue
 * @param {{ data?: HoldingValuation | null, fresh?: HoldingValuation | null } | null | undefined} freshValuation
 * @returns {{
 *   quantity: number | null,
 *   cost: number | null,
 *   price: number | null,
 *   marketValue: number | null,
 *   pnl: number | null,
 *   pnlPct: number | null,
 *   weightPct: number | null,
 * }}
 */
function resolveDrawerEffectivePrice(detail, freshValuation = null) {
  const position = detail?.position || {}
  const dayQuote =
    position?.dayQuote && typeof position.dayQuote === 'object' ? position.dayQuote : null
  const fresh = resolveFreshValuationData(freshValuation)
  const freshCodeMatches = !fresh.code || String(fresh.code) === String(detail?.code)
  const freshPrice = freshCodeMatches ? firstFiniteNumber([fresh.currentPrice]) : null
  // Valuation file price is usable ONLY when it explicitly states its own price date (never updatedAt).
  const freshAsOf =
    freshPrice != null && freshPrice > 0
      ? normalizeTradingDayKey(
          fresh.currentPriceAsOf || fresh.asOf || fresh.priceAsOf || fresh.priceDate
        )
      : null

  const dayQuotePrice =
    dayQuote?.current === true ? firstFormattedPositionNumber([dayQuote.price]) : null
  const dayQuoteAsOf =
    dayQuotePrice != null && dayQuotePrice > 0
      ? normalizeTradingDayKey(
          dayQuote.day || position.asOf || position.priceAsOf || position.priceDate
        )
      : null

  const storedPositionPrice = firstFormattedPositionNumber([
    position.price,
    position.currentPrice,
    position.lastPrice,
  ])
  const storedPositionAsOf =
    storedPositionPrice != null && storedPositionPrice > 0
      ? normalizeTradingDayKey(position.asOf || position.priceAsOf || position.priceDate)
      : null

  const basePrice =
    dayQuotePrice != null && dayQuotePrice > 0
      ? dayQuotePrice
      : storedPositionPrice != null && storedPositionPrice > 0
        ? storedPositionPrice
        : null
  const baseAsOf = dayQuotePrice != null && dayQuotePrice > 0 ? dayQuoteAsOf : storedPositionAsOf
  // Reference session day: if dayQuote tracks today's session (even when current=false), an older
  // valuation file cannot backfill a missing-price holding with yesterday's price.
  const comparisonDay =
    dayQuoteAsOf || normalizeTradingDayKey(dayQuote?.day) || storedPositionAsOf || null

  if (
    freshPrice != null &&
    freshPrice > 0 &&
    freshAsOf != null &&
    (comparisonDay == null || freshAsOf > comparisonDay)
  ) {
    return { price: freshPrice, asOf: freshAsOf, source: 'fresh-valuation' }
  }

  if (basePrice != null && basePrice > 0) {
    return {
      price: basePrice,
      asOf: baseAsOf,
      source: dayQuotePrice != null ? 'day-quote' : 'position',
    }
  }

  return { price: null, asOf: null, source: 'missing' }
}

export function resolveDrawerPositionMetrics(detail, portfolioTotalValue, freshValuation = null) {
  const position = detail?.position || {}
  const quantity = firstFormattedPositionNumber([position.qty, position.shares, position.quantity])
  const cost = firstFormattedPositionNumber([position.cost, position.avgCost, position.averageCost])
  const effectivePrice = resolveDrawerEffectivePrice(detail, freshValuation)
  const { price } = effectivePrice
  // C1 (ROOT-A consumer honesty): a missing-price holding is normalized to
  // price=0 / value=0 / pnl=-cost / pct=-100. A real quote is always > 0, so a
  // non-positive resolved price means the price is unknown — surface
  // value/pnl/pct/weight as `—` instead of a fabricated -100% wipeout.
  // qty + cost stay (user-entered, genuinely known).
  if (isMissingPriceLike({ qty: quantity, price }) || price == null || price <= 0) {
    return {
      quantity,
      cost,
      price: null,
      marketValue: null,
      pnl: null,
      pnlPct: null,
      weightPct: null,
    }
  }
  const rawPositionPrice = firstFormattedPositionNumber([
    position.price,
    position.currentPrice,
    position.lastPrice,
  ])
  const priceOverridden =
    effectivePrice.source === 'fresh-valuation' ||
    (effectivePrice.source === 'day-quote' &&
      (rawPositionPrice == null || Math.abs(price - rawPositionPrice) > 1e-9))
  const costBasis =
    quantity != null && cost != null
      ? calculateHoldingCostBasis(cost, quantity)
      : firstFormattedPositionNumber([position.totalCost, position.costBasis, position.bookValue])
  const computedMarketValue = quantity != null ? calculateHoldingMarketValue(price, quantity) : null
  const marketValue = priceOverridden
    ? (computedMarketValue ??
      firstFormattedPositionNumber([
        position.value,
        position.marketValue,
        position.market,
        position.totalValue,
      ]))
    : firstFormattedPositionNumber([
        position.value,
        position.marketValue,
        position.market,
        position.totalValue,
        computedMarketValue,
      ])
  const computedPnl =
    marketValue != null && costBasis != null
      ? calculateUnrealizedPnlFromValueAndCost(marketValue, costBasis)
      : null
  const pnl = priceOverridden
    ? (computedPnl ?? firstFiniteNumber([position.pnl, position.unrealizedPnl, position.totalPnl]))
    : firstFiniteNumber([position.pnl, position.unrealizedPnl, position.totalPnl, computedPnl])
  const computedPnlPct = calculateReturnPctFromPnlAndCost(pnl, costBasis)
  const pnlPct = priceOverridden
    ? (computedPnlPct ??
      firstFiniteNumber([position.pct, position.pnlPct, position.returnPct, position.retPct]))
    : firstFiniteNumber([
        position.pct,
        position.pnlPct,
        position.returnPct,
        position.retPct,
        computedPnlPct,
      ])
  const totalValue = firstFormattedPositionNumber([
    portfolioTotalValue,
    detail?.portfolioTotalValue,
    position.portfolioTotalValue,
  ])
  const dayQuoteMissing = !hasDayQuote(position)
  const dayQuote = /** @type {{ current?: boolean, price?: number | null } | undefined} */ (
    position?.dayQuote
  )
  const weightMarketValue = dayQuoteMissing
    ? null
    : dayQuote?.current && dayQuote.price != null && quantity != null
      ? calculateHoldingMarketValue(dayQuote.price, quantity)
      : marketValue
  const weightPct = dayQuoteMissing
    ? null
    : weightMarketValue != null && totalValue != null && totalValue > 0
      ? (weightMarketValue / totalValue) * 100
      : normalizeWeightPercent(
          firstFiniteNumber([position.weightPct, position.portfolioWeight, position.weight])
        )

  return { quantity, cost, price, marketValue, pnl, pnlPct, weightPct }
}

/**
 * @param {HoldingDetail} detail
 * @returns {boolean}
 */
function hasExplicitThesis(detail) {
  const explicit = normalizeText(detail?.thesis?.text)
  return Boolean(explicit && !['主線仍在', '尚未整理', '未設定'].includes(explicit))
}

/**
 * @param {HoldingDetail} detail
 * @returns {string}
 */
function resolveThesisText(detail) {
  return hasExplicitThesis(detail) ? normalizeText(detail?.thesis?.text) : EMPTY_THESIS_COPY
}

/**
 * Sprint C / B11 (2026-05-11): Merge fresh `/api/valuation` data over the
 * server-bundled dossier slice. Live fetch (useHoldingValuation) used to be
 * exclusive to HoldingDrillPane; canonical drawer now shares it for parity.
 *
 * Fresh fields (when present) win over dossier values so a stale Vercel
 * snapshot doesn't override a live PE band update.
 * @param {HoldingDetail} detail
 * @param {{ data?: any } | null | undefined} freshValuation
 * @returns {Array<{ label: string, value: string }>}
 */
function formatPercentileLabel(percentile) {
  if (percentile == null) return ''
  if (percentile >= 80) return '貴'
  if (percentile >= 60) return '中段偏貴'
  if (percentile >= 40) return '中段'
  if (percentile >= 20) return '中段偏便宜'
  return '便宜'
}

function formatYieldPercentileLabel(percentile) {
  if (percentile == null) return ''
  // Yield percentile inverts: high yield (top of self-history) = cheap
  if (percentile >= 80) return '便宜'
  if (percentile >= 60) return '中段偏便宜'
  if (percentile >= 40) return '中段'
  if (percentile >= 20) return '中段偏貴'
  return '貴'
}

/** Resolve only value-bound personal or qualified broker sources. */
function resolveDrawerPriceObservation(detail, freshValuation = null) {
  const position = detail?.position || {}
  const resolved = resolveDrawerEffectivePrice(detail, freshValuation)
  if (resolved.source === 'fresh-valuation') {
    const observation = {
      ...resolveFreshValuationData(freshValuation),
      code: detail?.code,
      price: resolved.price,
      asOf: resolved.asOf,
      targetPrice: position?.targetPrice,
      targetOrigin: position?.targetOrigin,
    }
    return {
      ...observation,
      asOf: resolveTargetPriceAsOf(observation, {}),
      priceAsOf: null,
      priceDate: null,
    }
  }
  return {
    ...position,
    price: resolved.price,
    asOf: resolved.asOf || resolveTargetPriceAsOf(position, detail?.targetDossier || {}),
  }
}

function resolveDrawerTargetPriceWithSource(detail, freshValuation = null) {
  const dossier = detail?.targetDossier || {}
  const observation = resolveDrawerPriceObservation(detail, freshValuation)
  const freshPrice = firstFiniteNumber([resolveFreshValuationData(freshValuation).currentPrice])
  const selected =
    freshPrice != null && !observation.asOf ? null : resolveOperationalTarget(observation, dossier)
  return {
    value: selected?.value ?? null,
    consensus: selected?.consensus || null,
    source:
      selected?.source === 'personal'
        ? 'manual'
        : selected?.source === 'broker'
          ? 'consensus'
          : selected?.source === 'thesis'
            ? 'thesis'
            : null,
  }
}

function resolveEffectiveHistoricalPerBand(detail, liveFinancials = null) {
  const dossierBand = detail?.valuation?.historicalPerBand || null
  if (dossierBand) return dossierBand
  if (
    liveFinancials?.status !== 'ready' ||
    !Array.isArray(liveFinancials.rows) ||
    liveFinancials.rows.length === 0
  ) {
    return null
  }
  const valuationHistory = Array.isArray(detail?.valuation?.valuationHistory)
    ? detail.valuation.valuationHistory
    : []
  if (valuationHistory.length === 0) return null
  const epsTtm = computeEpsTTM(liveFinancials.rows, { now: new Date() })
  if (epsTtm == null || epsTtm <= 0) return null
  const band = computeHistoricalPerBand(detail?.code, {
    perHistory: valuationHistory,
    epsTTM: epsTtm,
  })
  return band?.method === 'historical-per-band' ? band : null
}

function resolveValuationCells(detail, freshValuation = null, overridePerBand = undefined) {
  const dossierValuation = detail?.valuation || {}
  const fresh = resolveFreshValuationData(freshValuation)
  // R10: removed orphaned `const targetConsensus = ...` that became unused
  // when R9 dropped `consensusUpside` from the upside computation.
  const currentPrice = resolveDrawerEffectivePrice(detail, freshValuation).price
  // Phase 6.4 R8 (Codex R7 F1/F2 + Qwen R7 F1/F2 fix): source-aware target.
  // Resolves through the same priority as `resolveDrawerTargetPrice` so the
  // valuation cell and PricePositionBar always agree about WHICH source's
  // target is being displayed. The `source` tag drives:
  //   (a) the cell label — '個人目標價' vs '券商均目標' (no more mislabeling
  //       a user manual target as broker consensus)
  //   (b) the upside % — computed from the SAME target the user sees, not
  //       from broker-sourced consensusUpside that could describe a different
  //       target value
  const {
    value: targetPrice,
    source: targetSource,
    consensus: qualifiedConsensus,
  } = resolveDrawerTargetPriceWithSource(detail, freshValuation)
  const dividendYield = firstFiniteNumber([fresh.dividendYield, dossierValuation.dividendYield])
  // Phase 6.4 R9 (Codex R8 P1 F2 fix): always recompute distancePct from the
  // SAME target the user sees. Pre-R9 borrowed `consensusUpside` (a pooled
  // `firstFiniteNumber` of `fresh.targetUpside / dossier.targetUpside /
  // targetConsensus.upside`) for all non-manual sources — but that upside
  // describes whatever target value was current in its source object, which
  // can be DIFFERENT from `targetPrice` (e.g. fresh fetch returned a
  // zero-sentinel target but kept a precomputed `targetUpside: 6.1` from
  // an older response; we now display dossier 1100, but rendered +6.1%
  // describes the consensus 1050 the broker assumed). The simplest correct
  // shape is: compute upside from `(targetPrice - currentPrice) / currentPrice`
  // for every source. The precomputed broker upside cannot be trusted across
  // a target source boundary.
  const distancePct =
    targetPrice != null && currentPrice != null && currentPrice > 0
      ? ((targetPrice - currentPrice) / currentPrice) * 100
      : null
  const roundedDistancePct =
    distancePct == null ? null : (roundForSignedDisplay(distancePct, 1) ?? 0)

  const cells = []

  // Broker analyst block — show only when target available
  if (targetPrice != null) {
    // Phase 6.4 R8/R9: label reflects the actual data source class.
    //   - 'manual'  → "個人目標價" (typed into 個人目標價 row input)
    //   - 'thesis'  → "論述目標價" (set in the thesis card; user planning)
    //   - 'fresh' | 'dossier' | 'consensus' → "券商均目標" (broker-class)
    // R9 (Codex R8 F1 fix): pre-R9 the 'thesis' source was collapsed into
    // the broker label because the resolver tagged everything from
    // `dossierValuation.targetPrice` as `'dossier'`. The thesis path is
    // user-origin per `holdingDetailDossier.js:182-186`.
    // G5: a broker-class target that is really a single source / low-coverage split average must not
    // wear the「券商均目標」consensus label in the detail pane either.
    const brokerConsensus = qualifiedConsensus || {}
    const brokerLabel =
      targetConsensusLabel(qualifiedConsensus) ||
      (brokerConsensus.isSingleSource
        ? '單一來源'
        : brokerConsensus.consensusQuality === 'sparse'
          ? '低覆蓋均值'
          : '券商均目標')
    const targetLabel =
      targetSource === 'manual'
        ? '個人目標價'
        : targetSource === 'thesis'
          ? '論述目標價'
          : brokerLabel
    const isStatisticTarget =
      targetSource === 'consensus' && qualifiedConsensus?.source === 'aggregate'
    const targetDateText = formatTargetReportDay(qualifiedConsensus?.latestTargetDate)
    const targetDateSub =
      targetSource === 'consensus' && targetDateText
        ? isStatisticTarget
          ? `統計截至 ${targetDateText}`
          : `報告日 ${targetDateText}`
        : null
    cells.push({
      label: targetLabel,
      value: isStatisticTarget
        ? `$${formatStatisticNumber(targetPrice)}`
        : formatDrawerPrice(targetPrice),
      sub: targetDateSub,
    })
    cells.push({
      label: isStatisticTarget
        ? `距${targetConsensusLabel(qualifiedConsensus).replace(/^機構/, '')}`
        : '距目標價',
      value:
        roundedDistancePct == null
          ? '—'
          : `${roundedDistancePct >= 0 ? '+' : '−'}${Math.abs(roundedDistancePct).toFixed(1)}%`,
    })
  }

  // Card 1 · 歷史 PER 分位 + 估值區間
  const perBand =
    overridePerBand !== undefined ? overridePerBand : dossierValuation?.historicalPerBand
  if (perBand && perBand.midPoint != null && perBand.perMid != null) {
    const currentPe = toNullableNumber(dossierValuation.pe)
    // FinMind's daily TaiwanStockPER emits PER=0 for loss-making / zero-trailing-EPS stocks. A
    // `!= null` guard passes that 0 through and renders a fabricated 「本益比 0.0x」 (reads as an
    // ultra-cheap valuation for a company that is actually losing money). Require > 0, matching the
    // rest of the codebase (valuationEngine.js:39 `per > 0`, dossierUtils.js:87/745 `per !== 0`);
    // the historical 中位/估值區間 band still renders, the fabricated current-PER prefix does not.
    const peCurrentText = currentPe != null && currentPe > 0 ? `${currentPe.toFixed(1)}x · ` : ''
    const bandText =
      perBand.lowerBound != null && perBand.upperBound != null
        ? ` · 估值區間 ${Math.round(perBand.lowerBound)}-${Math.round(perBand.midPoint)}-${Math.round(perBand.upperBound)}`
        : ''
    cells.push({
      label: 'PER 5 年分位',
      value: `${peCurrentText}中位 ${perBand.perMid.toFixed(1)}x${bandText}`,
    })
  }

  // Card 2 · 殖利率（自身 5 年分位 OR 當前殖利率）
  const yieldStat = dossierValuation?.dividendYieldPercentile
  if (yieldStat && yieldStat.percentile != null && yieldStat.current != null) {
    const label = formatYieldPercentileLabel(yieldStat.percentile)
    cells.push({
      label: '殖利率分位',
      value: `${yieldStat.current.toFixed(2)}% · 5 年 ${yieldStat.percentile} 分位（${label}）`,
    })
  } else if (dividendYield != null) {
    cells.push({
      label: '殖利率',
      value: `${dividendYield.toFixed(2)}%`,
    })
  }

  // Card 3 · PBR 區間（資料齊備就秀；不限制產業 — UI 自行決定看不看）
  const pbrStat = dossierValuation?.pbrBand
  if (pbrStat && pbrStat.percentile != null && pbrStat.current != null) {
    const label = formatPercentileLabel(pbrStat.percentile)
    cells.push({
      label: 'PBR 5 年分位',
      value: `${pbrStat.current.toFixed(2)}x · ${pbrStat.percentile} 分位（${label}）`,
    })
  }

  return cells
}

/**
 * Charter P4 R2: extract per/pbr/yield bands + hairline price + broker target
 * for the 3-method number-line. Returns `usableBandCount` so caller can apply
 * the R2 ≥2-band drawer-render gate (a single method does not constitute a
 * "3-method" comparison).
 *
 * R2 fix (Codex R1 §2): use `dossierValuation.currentPrice` for the hairline
 * coordinate system — that is the price the PBR/Yield bands were
 * identity-derived from (`BV = price/pbr`, `DPS = price × yield/100` in
 * `buildValuationSlice`). Using `fresh.currentPrice` here would mix
 * coordinate systems: the hairline would render against stale bands and
 * falsely show "rich/cheap" movement. The live `PricePositionBar` above
 * uses fresh price for its own remit; this number-line uses the band anchor.
 *
 * @param {HoldingDetail} detail
 * @param {{ data?: any } | null | undefined} freshValuation
 * @returns {{
 *   perBand: any | null,
 *   pbrBand: any | null,
 *   yieldBand: any | null,
 *   currentPrice: number | null,
 *   targetPrice: number | null,
 *   usableBandCount: number,
 * }}
 */
function resolveValuationNumberLineProps(
  detail,
  freshValuation = null,
  closeByDate = null,
  overridePerBand = undefined
) {
  const dossierValuation = detail?.valuation || {}
  const hasDayQuoteTag = detail?.position?.dayQuote && typeof detail.position.dayQuote === 'object'
  const effectivePrice = hasDayQuoteTag ? resolveDrawerEffectivePrice(detail, freshValuation) : null
  const currentPrice = hasDayQuoteTag
    ? effectivePrice.source !== 'position' ||
      firstFiniteNumber([detail?.position?.price, detail?.position?.currentPrice]) != null
      ? effectivePrice.price
      : null
    : firstFiniteNumber([
        dossierValuation.currentPrice,
        detail?.position?.price,
        detail?.position?.currentPrice,
        detail?.currentPrice,
      ])
  // R3 (Codex R2 §P1a): source-aware target label matches resolveValuationCells.
  const {
    value: targetPrice,
    source: targetSource,
    consensus: qualifiedConsensus,
  } = resolveDrawerTargetPriceWithSource(detail, freshValuation)
  // G5 B4: the number-line broker label is a second consumer — quality-gate it too.
  const numberLineConsensus = qualifiedConsensus || {}
  const brokerLabel =
    targetConsensusLabel(qualifiedConsensus) ||
    (numberLineConsensus.isSingleSource
      ? '單一來源'
      : numberLineConsensus.consensusQuality === 'sparse'
        ? '低覆蓋均值'
        : '券商均目標')
  const targetLabel =
    targetSource === 'manual'
      ? '個人目標價'
      : targetSource === 'thesis'
        ? '論述目標價'
        : brokerLabel
  const perBand =
    overridePerBand !== undefined ? overridePerBand : dossierValuation?.historicalPerBand || null
  let pbrBand = dossierValuation?.pbrBand || null
  let yieldBand = dossierValuation?.yieldBand || null
  if (
    dossierValuation?.valuationAnchorClosePrice == null &&
    dossierValuation?.valuationDate &&
    Array.isArray(dossierValuation?.valuationHistory) &&
    closeByDate &&
    typeof closeByDate === 'object'
  ) {
    const sameDayClose = toNullableNumber(closeByDate[dossierValuation.valuationDate])
    if (sameDayClose != null && sameDayClose > 0) {
      const anchored = buildAnchoredValuationBands({
        code: detail?.code,
        valuationHistory: dossierValuation.valuationHistory,
        anchorClosePrice: sameDayClose,
      })
      pbrBand = anchored.pbrBand
      yieldBand = anchored.yieldBand
    }
  }
  const isUsable = (band) =>
    band &&
    typeof band.lowerBound === 'number' &&
    typeof band.midPoint === 'number' &&
    typeof band.upperBound === 'number' &&
    band.lowerBound > 0
  const usableBandCount =
    (isUsable(perBand) ? 1 : 0) + (isUsable(pbrBand) ? 1 : 0) + (isUsable(yieldBand) ? 1 : 0)
  return {
    perBand,
    pbrBand,
    yieldBand,
    currentPrice,
    targetPrice: targetSource === 'consensus' ? null : targetPrice,
    targetLabel,
    usableBandCount,
  }
}

/**
 * @param {string | null | undefined} dateStr
 * @returns {string}
 */
function formatFreshnessSub(dateStr) {
  const raw = normalizeText(dateStr)
  if (!raw) return '待補'
  // Relative age ("N 天前/後/今日") on the Taipei market calendar. calendarDaysBetween(date, now) =
  // today − date in whole calendar days, DST-immune and Taipei-anchored (the old raw-ms floor on a
  // local-midnight parse was off-by-one across a spring-forward, and a viewer-local age drifts a
  // Taipei market date for a non-Taipei user). Null → unparseable, keep the raw string.
  const ageDays = calendarDaysBetween(raw, new Date())
  if (ageDays == null) return raw
  // A future-dated entry (upcoming scheduled event) is "N 天後", NOT 今日 —
  // collapsing it to 今日 contradicted computeFreshnessGrade, which now grades
  // future dates fresh. Both sides read the same signed age. (screenshot-4 fix)
  if (ageDays < 0) return `${-ageDays} 天後`
  if (ageDays === 0) return '今日'
  if (ageDays === 1) return '昨日'
  if (ageDays < 7) return `${ageDays} 天前`
  return formatDateLabel(raw)
}

/**
 * Map dossier freshness grade ('fresh' | 'aging' | 'stale' | 'missing' | 'unverified') → chip status.
 * @param {string | undefined} grade
 * @returns {'fresh' | 'aging' | 'stale' | 'missing' | 'unverified'}
 */
function mapFreshnessChipStatus(grade) {
  if (grade === 'unverified') return 'unverified'
  if (grade === 'fresh') return 'fresh'
  if (grade === 'missing') return 'missing'
  if (grade === 'aging') return 'aging'
  if (grade === 'stale') return 'stale'
  return 'missing'
}

const FRESHNESS_STATUS_GRADES = new Set(['fresh', 'aging', 'stale', 'missing', 'unverified'])

const FRESHNESS_CHIP_DEFS = [
  { key: 'targets', label: '估值' },
  { key: 'fundamentals', label: '基本面' },
  { key: 'daily', label: '收盤摘要' },
  { key: 'events', label: '事件' },
]

/**
 * @param {HoldingDetail} detail
 * @returns {{ phase: 'skeleton' | 'final', chips: Array<{ key: string, label: string, status: 'fresh' | 'aging' | 'stale' | 'missing' | 'unverified', sub: string }> }}
 */
function resolveFreshnessChipView(detail) {
  const freshness =
    detail?.freshness && typeof detail.freshness === 'object' && !Array.isArray(detail.freshness)
      ? detail.freshness
      : null
  const statuses =
    freshness?.statuses &&
    typeof freshness.statuses === 'object' &&
    !Array.isArray(freshness.statuses)
      ? freshness.statuses
      : null

  if (!freshness || !statuses) return { phase: 'skeleton', chips: [] }

  const chips = []
  for (const def of FRESHNESS_CHIP_DEFS) {
    if (!Object.prototype.hasOwnProperty.call(statuses, def.key)) {
      return { phase: 'skeleton', chips: [] }
    }
    const grade = statuses[def.key]
    if (!FRESHNESS_STATUS_GRADES.has(grade)) {
      return { phase: 'skeleton', chips: [] }
    }
    chips.push({
      key: def.key,
      label: def.label,
      status: mapFreshnessChipStatus(grade),
      sub:
        grade === 'unverified'
          ? '報告日期不明，已留作參考'
          : formatFreshnessSub(freshness[def.key]),
    })
  }

  return { phase: 'final', chips }
}

/**
 * @param {HoldingDetail} detail
 * @returns {{ label: string, status: 'present' | 'degraded' | 'absent', sub: string }}
 */
function resolveCompletenessChip(detail) {
  const completeness =
    detail?.completeness && typeof detail.completeness === 'object' ? detail.completeness : {}
  const states = Object.values(completeness)
    .map((value) => normalizeText(value).toLowerCase())
    .filter(Boolean)
  const presentCount = states.filter((state) => state === 'present').length
  const totalCount = states.length

  // PR-B R2 (Codex PR-B R1 P2): renamed "資料完整度" → "研究資料"
  // because `buildDossierCompleteness` only counts 6 research datasets
  // (finmind / targets / news / kb / valuation / institutional).
  // Pre-rename, users saw `資料完整度 1/6` even when they had current
  // P&L and seeded targets — the chip suggested "drawer is broken"
  // when actually it was "research sources still loading." New label
  // makes the scope explicit; the underlying source list and count
  // are unchanged.
  if (totalCount > 0 && presentCount === totalCount) {
    return { label: '研究資料', status: 'present', sub: `${presentCount}/${totalCount}` }
  }

  const hasRecoverableData = presentCount > 0 || states.some((state) => state === 'degraded')
  if (hasRecoverableData || states.some((state) => state === 'failed')) {
    return { label: '研究資料', status: 'degraded', sub: `${presentCount}/${totalCount || 6}` }
  }

  return { label: '研究資料', status: 'absent', sub: '待補' }
}

/**
 * @param {HoldingDetail} detail
 * @returns {Array<{ date: string, body: string }>}
 */
function resolveRecentMentions(detail) {
  const mentions = Array.isArray(detail?.recentDailyMentions) ? detail.recentDailyMentions : []
  return mentions.slice(0, 3).map((item) => ({
    date: formatDateLabel(item?.date) || normalizeText(item?.reportStage) || '近 7 日',
    body: normalizeText(item?.mention) || '系統提及該檔但未抽出敘述。',
  }))
}

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function asPlainRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, any>} */ (value)
    : {}
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeStockCode(value) {
  if (!value || typeof value !== 'string') return ''
  const code = value.trim()
  if (!code) return ''
  return code
    .toUpperCase()
    .replace(/\s+(TW|TWO|TPE)$/i, '.$1')
    .replace(/\s+/g, '')
    .replace(/[-.](TW|TWO|TPE)$/i, '')
    .replace(/^TPE[-.]/i, '')
    .trim()
}

/**
 * @param {Record<string, any>} row
 * @returns {string}
 */
function resolveStockBoundaryRowCode(row) {
  return normalizeStockCode(row.code || row.stockCode || row.symbol || row.ticker)
}

/**
 * @param {Record<string, any>} report
 * @param {string} normalizedCode
 * @returns {Record<string, any> | null}
 */
function findStockBreakdownRow(report, normalizedCode) {
  if (!normalizedCode) return null
  const rows = Array.isArray(report.stockBreakdownRows) ? report.stockBreakdownRows : []
  for (const item of rows) {
    const row = asPlainRecord(item)
    if (resolveStockBoundaryRowCode(row) === normalizedCode) return row
  }
  return null
}

/**
 * @param {Record<string, any>} report
 * @param {string} normalizedCode
 * @returns {Record<string, any>}
 */
function resolveFundamentalHydrationByMetric(report, normalizedCode) {
  const steps = asPlainRecord(asPlainRecord(report.analysisTrace).steps)
  const hydration = asPlainRecord(steps.fundamentalHydration)
  const byCode = asPlainRecord(hydration.byCode)
  const exact = asPlainRecord(byCode[normalizedCode])
  if (exact.byMetric && typeof exact.byMetric === 'object') return asPlainRecord(exact.byMetric)

  for (const [code, entry] of Object.entries(byCode)) {
    if (normalizeStockCode(code) !== normalizedCode) continue
    return asPlainRecord(asPlainRecord(entry).byMetric)
  }
  return {}
}

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function unwrapMetricValue(value) {
  const record = asPlainRecord(value)
  const nestedValue = record.value
  if (nestedValue && typeof nestedValue === 'object' && !Array.isArray(nestedValue)) {
    return { ...record, ...asPlainRecord(nestedValue) }
  }
  return record
}

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function firstMetricRecord(value) {
  if (Array.isArray(value)) return asPlainRecord(value[0])
  return asPlainRecord(value)
}

/**
 * @param {number} value
 * @param {number} digits
 * @returns {string}
 */
function formatTrimmedFixed(value, digits) {
  return value
    .toFixed(digits)
    .replace(/\.0+$/u, '')
    .replace(/(\.\d*?)0+$/u, '$1')
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatCompactEvidenceAmount(value) {
  const number = toNullableNumber(value)
  if (number == null) return ''
  const abs = Math.abs(number)
  if (abs >= 1_000_000_000_000) {
    const scaled = abs / 1_000_000_000_000
    const digits = scaled < 10 ? 2 : 1
    const rounded = roundForSignedDisplay(number / 1_000_000_000_000, digits) ?? 0
    return `${rounded < 0 ? '-' : ''}${formatTrimmedFixed(Math.abs(rounded), digits)}T`
  }
  if (abs >= 1_000_000_000) {
    const scaled = abs / 1_000_000_000
    const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
    const rounded = roundForSignedDisplay(number / 1_000_000_000, digits) ?? 0
    return `${rounded < 0 ? '-' : ''}${formatTrimmedFixed(Math.abs(rounded), digits)}B`
  }
  if (abs >= 1_000_000) {
    const scaled = abs / 1_000_000
    const digits = scaled >= 100 ? 1 : 2
    const rounded = roundForSignedDisplay(number / 1_000_000, digits) ?? 0
    return `${rounded < 0 ? '-' : ''}${formatTrimmedFixed(Math.abs(rounded), digits)}M`
  }
  const rounded = roundForSignedDisplay(number, 3) ?? 0
  return `${rounded < 0 ? '-' : ''}${Math.abs(rounded).toLocaleString('zh-TW')}`
}

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string}
 */
function formatBoundaryNumber(value, digits = 1) {
  const number = toNullableNumber(value)
  return number == null ? '' : formatTrimmedFixed(number, digits)
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatMissingDataChip(value) {
  const text = normalizeText(value)
  if (!text) return ''
  if (/待公告|待補|未公告|未公布|缺|不可計算/u.test(text)) return text
  return `${text}待公告`
}

/**
 * @param {Record<string, any>} metric
 * @param {Record<string, any>} fundamentals
 * @returns {string}
 */
function buildRevenueBoundaryChip(metric, fundamentals) {
  const revenue = unwrapMetricValue(metric)
  const fallbackRevenue = firstMetricRecord(fundamentals.revenue)
  const amount = firstFiniteNumber([
    revenue.revenue,
    revenue.value,
    fallbackRevenue.revenue,
    fallbackRevenue.value,
    fundamentals.revenueValue,
  ])
  const period = normalizeText(
    revenue.period ||
      revenue.effectiveMonth ||
      fallbackRevenue.period ||
      fallbackRevenue.effectiveMonth ||
      fundamentals.revenueMonth
  )
  if (amount == null || !period) return ''
  const yoy = firstFiniteNumber([
    revenue.revenueYoY,
    fallbackRevenue.revenueYoY,
    fundamentals.revenueYoY,
  ])
  const yoyText = yoy == null ? '' : ` (YoY ${formatDrawerSignedPercent(yoy, 1)})`
  return `月營收 ${period} NT$${formatCompactEvidenceAmount(amount)}${yoyText}`
}

/**
 * @param {Record<string, any>} metric
 * @param {Record<string, any>} fundamentals
 * @returns {string}
 */
function buildQuarterlyBoundaryChip(metric, fundamentals) {
  const financials = unwrapMetricValue(metric)
  const quarterly = firstMetricRecord(fundamentals.quarterly)
  const period = normalizeText(financials.period || quarterly.period)
  const eps = firstFiniteNumber([financials.eps, quarterly.eps])
  const roe = firstFiniteNumber([financials.roe, quarterly.roe])
  if (!period || (eps == null && roe == null)) return ''
  const parts = []
  if (eps != null) parts.push(`EPS=${formatBoundaryNumber(eps, 2)}`)
  if (roe != null) parts.push(`單季ROE=${formatBoundaryNumber(roe, 1)}%`)
  return `${period} ${parts.join(' ')}`
}

/**
 * @param {Record<string, any>} metric
 * @param {Record<string, any>} fundamentals
 * @returns {string}
 */
function buildBalanceSheetBoundaryChip(metric, fundamentals) {
  const balanceSheet = unwrapMetricValue(metric)
  const fallbackBalanceSheet = firstMetricRecord(fundamentals.balanceSheet)
  const totalAssets = firstFiniteNumber([
    balanceSheet.totalAssets,
    fallbackBalanceSheet.totalAssets,
  ])
  const shareholderEquity = firstFiniteNumber([
    balanceSheet.shareholderEquity,
    fallbackBalanceSheet.shareholderEquity,
  ])
  if (totalAssets == null && shareholderEquity == null) return ''
  const parts = []
  if (totalAssets != null) parts.push(`總資產=${formatCompactEvidenceAmount(totalAssets)}`)
  if (shareholderEquity != null) {
    parts.push(`股東權益=${formatCompactEvidenceAmount(shareholderEquity)}`)
  }
  return parts.join(' ')
}

/**
 * @param {Record<string, any>} metric
 * @param {Record<string, any>} fundamentals
 * @returns {string}
 */
function buildCashFlowBoundaryChip(metric, fundamentals) {
  const cashFlow = unwrapMetricValue(metric)
  const fallbackCashFlow = firstMetricRecord(fundamentals.cashFlow)
  const operatingCF = firstFiniteNumber([cashFlow.operatingCF, fallbackCashFlow.operatingCF])
  if (operatingCF == null) return ''
  return `營業CF=${formatCompactEvidenceAmount(operatingCF)}`
}

/**
 * @param {Record<string, any>} financialsMetric
 * @param {Record<string, any>} fundamentals
 * @returns {Record<string, any>}
 */
function resolveRoeProvenance(financialsMetric, fundamentals) {
  const financials = unwrapMetricValue(financialsMetric)
  const financialsProvenance = asPlainRecord(financials.provenance)
  const quarterly = firstMetricRecord(fundamentals.quarterly)
  const quarterlyProvenance = asPlainRecord(quarterly.provenance)
  return asPlainRecord(financialsProvenance.roe || quarterlyProvenance.roe)
}

const ROE_SUPPRESS_REASON_LABELS = {
  missing_balance_sheet: 'ROE 等資產負債表',
  missing_net_income: 'ROE 等淨利欄',
  missing_equity: 'ROE 等股東權益欄',
  nonpositive_equity: '股東權益為負 · ROE 暫不可計算',
}

/**
 * @param {Record<string, any>} provenance
 * @returns {string}
 */
function buildRoeBoundaryChip(provenance) {
  const reason = normalizeText(provenance.suppressedReason)
  if (!reason) return ''
  if (reason === 'period_mismatch') {
    const finQuarter = normalizeText(provenance.finQuarter)
    const bsQuarter = normalizeText(provenance.bsQuarter)
    return finQuarter && bsQuarter
      ? `ROE 季別不對齊 (${finQuarter} 淨利 vs ${bsQuarter} 股東權益)`
      : 'ROE 季別不對齊'
  }
  return ROE_SUPPRESS_REASON_LABELS[reason] || ''
}

/**
 * @param {HoldingDetail} detail
 * @param {unknown} dailyReport
 * @returns {{ row: Record<string, any> | null, verdict: string, chips: Array<{ key: string, text: string }>, date: string, isFallback: boolean }}
 */
function resolveStockDataBoundary(detail, dailyReport) {
  const report = asPlainRecord(dailyReport)
  const normalizedCode = normalizeStockCode(detail?.code)
  const closeBoundarySlice = asPlainRecord(detail?.closeBoundarySlice)
  const sliceRow = asPlainRecord(closeBoundarySlice.row)
  const sliceRowMatches =
    Object.keys(sliceRow).length > 0 && resolveStockBoundaryRowCode(sliceRow) === normalizedCode
  const row = sliceRowMatches ? sliceRow : findStockBreakdownRow(report, normalizedCode)
  if (!row) return { row: null, verdict: '', chips: [], date: '', isFallback: false }

  const byMetric = sliceRowMatches
    ? asPlainRecord(closeBoundarySlice.byMetric)
    : resolveFundamentalHydrationByMetric(report, normalizedCode)
  const fundamentals = {
    ...asPlainRecord(detail?.fundamentals),
    ...asPlainRecord(row.fundamentals),
  }
  const missingDataChips = (Array.isArray(row.missingData) ? row.missingData : [])
    .map((item) => formatMissingDataChip(item))
    .filter(Boolean)
    .map((text, index) => ({ key: `missing-${index}-${text}`, text }))
  const evidenceChips = [
    ['revenue', buildRevenueBoundaryChip(asPlainRecord(byMetric.revenue), fundamentals)],
    ['quarterly', buildQuarterlyBoundaryChip(asPlainRecord(byMetric.financials), fundamentals)],
    [
      'balanceSheet',
      buildBalanceSheetBoundaryChip(asPlainRecord(byMetric.balanceSheet), fundamentals),
    ],
    ['cashFlow', buildCashFlowBoundaryChip(asPlainRecord(byMetric.cashFlow), fundamentals)],
    [
      'roeBoundary',
      buildRoeBoundaryChip(resolveRoeProvenance(asPlainRecord(byMetric.financials), fundamentals)),
    ],
  ]
    .filter(([, text]) => Boolean(text))
    .map(([key, text]) => ({ key, text }))

  return {
    row,
    verdict:
      normalizeText(row.verdict || row.aiJudgment || row.judgment || row.summary) ||
      '收盤判定資料待補。',
    chips: [...missingDataChips, ...evidenceChips],
    date:
      normalizeText(
        (sliceRowMatches ? closeBoundarySlice.date : null) ||
          row.date ||
          row.tradeDate ||
          row.asOfDate ||
          report.date ||
          report.marketDate
      ) || '',
    isFallback: Boolean(sliceRowMatches && closeBoundarySlice.isFallback),
  }
}

function resolveLatestResearch(detail) {
  const slice =
    detail?.latestResearchSlice && typeof detail.latestResearchSlice === 'object'
      ? detail.latestResearchSlice
      : null
  const summary = normalizeText(slice?.summary)
  if (!slice || !summary) return null

  return {
    date: formatDateLabel(slice.date) || normalizeText(slice.date) || '近期',
    headline: normalizeText(slice.headline) || '最新研究',
    summary,
    source: normalizeText(slice.sourceReportId),
  }
}

function resolveRelatedEventItems(detail) {
  const events = Array.isArray(detail?.relatedEvents) ? detail.relatedEvents : []
  return events
    .map((event, index) => {
      const label = normalizeText(event?.label)
      if (!label) return null
      return {
        key: `${event?.date || 'event'}-${label}-${index}`,
        date: formatDateLabel(event?.date) || normalizeText(event?.date) || '待定',
        label,
        meta: [event?.status, event?.source, event?.recordType]
          .map((value) => normalizeText(value))
          .filter(Boolean)
          .join(' · '),
        link: sanitizeHref(event?.link),
      }
    })
    .filter(Boolean)
    .slice(0, 5)
}

const RISK_CHIP_LABELS = {
  warning: '注意股',
  disposition: '處置股',
  measures: '變更交易',
}

function normalizeRiskChipType(value = '') {
  const normalized = normalizeText(value).toLowerCase()
  if (normalized === 'warning' || normalized.includes('注意') || normalized.includes('警示')) {
    return 'warning'
  }
  if (
    normalized === 'disposition' ||
    normalized.includes('處置') ||
    normalized.includes('dispose')
  ) {
    return 'disposition'
  }
  if (
    normalized === 'measures' ||
    normalized.includes('變更') ||
    normalized.includes('分盤') ||
    normalized.includes('管理')
  ) {
    return 'measures'
  }
  return ''
}

function resolveRiskChips(detail) {
  const active = Array.isArray(detail?.risk?.active) ? detail.risk.active : []
  return active
    .map((risk, index) => {
      const type = normalizeRiskChipType(risk?.type)
      if (!type) return null
      const reason = normalizeText(risk?.reason)
      const startDate = formatDateLabel(risk?.startDate) || normalizeText(risk?.startDate)
      const endDate = formatDateLabel(risk?.endDate) || normalizeText(risk?.endDate)
      const daysRemaining = toNullableNumber(risk?.daysRemaining)
      return {
        key: `${type}-${risk?.startDate || index}-${reason}`,
        type,
        label: RISK_CHIP_LABELS[type] || type,
        dateText: endDate
          ? `${startDate || '生效'} 至 ${endDate}`
          : startDate
            ? `since ${startDate}`
            : '',
        reason,
        daysRemaining,
      }
    })
    .filter(Boolean)
    .slice(0, 3)
}

/**
 * @param {unknown} series
 * @returns {number[]}
 */
function resolveFlowSeries(series) {
  if (!Array.isArray(series)) return []
  const values = series
    .map((item) => {
      if (typeof item === 'number') return item
      if (!item || typeof item !== 'object') return null
      const record = /** @type {Record<string, unknown>} */ (item)
      return firstFiniteNumber([record.value, record.net, record.netBuy, record.amount])
    })
    .filter((value) => value != null)
  return values.slice(-INSTITUTIONAL_WINDOW_DAYS)
}

/**
 * @param {unknown} series
 * @returns {Array<{ date: string, value: number }>}
 */
function resolveShareholdingRatioSeries(series) {
  if (!Array.isArray(series)) return []
  return series
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null
      const record = /** @type {Record<string, unknown>} */ (item)
      const value = firstFiniteNumber([record.foreignShareRatio, record.value, record.ratio])
      if (value == null) return null
      return {
        date: normalizeText(record.date) || String(index + 1),
        value,
      }
    })
    .filter(Boolean)
    .slice(-5)
}

/**
 * @param {Element | null | undefined} container
 * @returns {Array<HTMLElement>}
 */

function DSection({ caps, children }) {
  return (
    <section className="holding-drawer-section" data-testid="holding-drawer-section">
      <div className="holding-drawer-section-caps">{caps}</div>
      <div className="holding-drawer-section-body">{children}</div>
    </section>
  )
}

function DCell({ label, value, sub = null, small = false }) {
  return (
    <div className={`holding-drawer-dcell${small ? ' is-small' : ''}`}>
      <div className="holding-drawer-dcell-label">{label}</div>
      <div className="holding-drawer-dcell-value">{value}</div>
      {sub ? (
        <div className="holding-drawer-dcell-sub">{renderTextWithNoWrapDates(sub)}</div>
      ) : null}
    </div>
  )
}

function FreshChip({ label, status, sub, testId }) {
  const text =
    status === 'unverified'
      ? '僅參考'
      : status === 'fresh'
        ? '最新'
        : status === 'aging'
          ? '稍舊'
          : status === 'stale'
            ? '偏舊'
            : '未蒐集'
  return (
    <div className={`holding-drawer-fresh-chip is-${status}`} data-testid={testId}>
      <div className="holding-drawer-fresh-chip-head">
        <span className="holding-drawer-section-caps">{text}</span>
        <span>{label}</span>
      </div>
      <div className="num holding-drawer-fresh-chip-sub">{sub}</div>
    </div>
  )
}

function CompletenessChip({ label, status, sub, testId }) {
  const text = status === 'present' ? '完整' : status === 'degraded' ? '降級' : '缺'
  return (
    <div className={`holding-drawer-completeness-chip is-${status}`} data-testid={testId}>
      <div className="holding-drawer-fresh-chip-head">
        <span className="holding-drawer-section-caps">{text}</span>
        <span>{label}</span>
      </div>
      <div className="num holding-drawer-fresh-chip-sub">{sub}</div>
    </div>
  )
}

function FreshnessSkeletonChip({ testId, completeness = false }) {
  return (
    <div
      className={`${completeness ? 'holding-drawer-completeness-chip' : 'holding-drawer-fresh-chip'} skeleton`}
      data-testid={testId}
      aria-hidden="true"
      style={{
        minWidth: completeness ? 92 : 104,
        minHeight: 54,
      }}
    />
  )
}

function RiskChip({ chip }) {
  const meta =
    chip.type === 'disposition'
      ? { status: '處置', className: 'is-disposition' }
      : chip.type === 'measures'
        ? { status: '交易', className: 'is-measures' }
        : { status: '注意', className: 'is-warning' }
  const remaining =
    chip.daysRemaining == null
      ? ''
      : chip.daysRemaining === 0
        ? '今日結束'
        : `剩 ${chip.daysRemaining} 天`
  const detailText = [chip.dateText, remaining, chip.reason].filter(Boolean).join(' · ')

  return (
    <div
      className={`holding-drawer-risk-chip ${meta.className}`}
      data-testid="holding-drawer-risk-chip"
      title={chip.reason || chip.label}
    >
      <span className="holding-drawer-section-caps">{meta.status}</span>
      <span className="holding-drawer-risk-chip-label">{chip.label}</span>
      {detailText ? <span className="holding-drawer-risk-chip-detail">{detailText}</span> : null}
    </div>
  )
}

/**
 * @param {HoldingFlow | null | undefined} flow
 * @returns {string | null}
 */
function resolveFlowLastUpdated(flow) {
  const direct = normalizeText(flow?.lastUpdated)
  if (direct) return direct
  const series = Array.isArray(flow?.series) ? flow.series : []
  for (let i = series.length - 1; i >= 0; i -= 1) {
    const row = series[i]
    if (row && typeof row === 'object' && 'date' in row) {
      const candidate = normalizeText(/** @type {UnknownRecord} */ (row).date)
      if (candidate) return candidate
    }
  }
  return null
}

/**
 * @param {{ values: number[], total5d?: number | null, lastUpdated?: string | null, windowDays?: number | null }} props
 */
function FlowBars({
  values,
  total5d = null,
  lastUpdated = null,
  windowDays = INSTITUTIONAL_WINDOW_DAYS,
}) {
  const resolvedWindowDays = toNullableNumber(windowDays) ?? INSTITUTIONAL_WINDOW_DAYS
  const explicitTotal = toNullableNumber(total5d)
  const isComplete = explicitTotal != null && values.length >= resolvedWindowDays
  const roundedTotal = isComplete ? (roundForSignedDisplay(explicitTotal, 0) ?? 0) : null
  const maxAbs = Math.max(1, ...values.map((value) => Math.abs(value)))
  const asOfLabel = formatAsOfMonthDay(lastUpdated)
  const summaryText = isComplete
    ? `三大法人 5 日累計 ${roundedTotal >= 0 ? '+' : '−'}${Math.abs(roundedTotal).toLocaleString('zh-TW')} 張`
    : values.length < resolvedWindowDays
      ? `近 ${resolvedWindowDays} 個交易日只有 ${values.length} 天資料，不算累計`
      : `近 ${resolvedWindowDays} 個交易日資料不齊，不算累計`
  return (
    <>
      <div className="holding-drawer-flow-bars" aria-hidden="true">
        {values.map((value, index) => {
          const ratio = Math.abs(value) / maxAbs
          const barHeight = Math.max(2, Math.round(ratio * 60))
          const positive = value >= 0
          return (
            <div className="holding-drawer-flow-bar-cell" key={`${index}-${value}`}>
              <div
                className="holding-drawer-flow-bar is-positive"
                style={{ height: positive ? `${barHeight}px` : 0 }}
              />
              <div className="holding-drawer-flow-axis" />
              <div
                className="holding-drawer-flow-bar is-negative"
                style={{ height: positive ? 0 : `${barHeight}px` }}
              />
            </div>
          )
        })}
      </div>
      <div className="num holding-drawer-flow-summary">
        <span>{summaryText}</span>
        {asOfLabel ? (
          <span data-testid="holding-drawer-flow-as-of">（截至 {asOfLabel}）</span>
        ) : null}
      </div>
    </>
  )
}

function ShareholdingRatioTrend({ flow, series }) {
  const values = series.map((row) => row.value)
  const minValue = Math.min(...values)
  const maxValue = Math.max(...values)
  const range = Math.max(0.01, maxValue - minValue)
  const currentForeignRatio =
    toNullableNumber(flow?.currentForeignRatio) ?? series[series.length - 1]?.value ?? null
  const deltaForeignRatio5d = toNullableNumber(flow?.deltaForeignRatio5d)
  const upperLimitRatio = toNullableNumber(flow?.upperLimitRatio)
  const proximity = toNullableNumber(flow?.proximity)
  const lastUpdated = normalizeText(flow?.lastUpdated)
  const deltaClass =
    deltaForeignRatio5d == null || deltaForeignRatio5d === 0
      ? 'is-flat'
      : deltaForeignRatio5d > 0
        ? 'is-positive'
        : 'is-negative'
  const deltaMark =
    deltaForeignRatio5d == null || deltaForeignRatio5d === 0
      ? '→'
      : deltaForeignRatio5d > 0
        ? '↑'
        : '↓'
  const deltaDirectionText =
    deltaForeignRatio5d == null || deltaForeignRatio5d === 0
      ? '持平'
      : deltaForeignRatio5d > 0
        ? '上升'
        : '下降'
  const deltaAriaLabel =
    deltaForeignRatio5d == null
      ? '外資持股 5 日變化資料不足'
      : `外資持股 5 日${deltaDirectionText} ${formatDrawerSignedPercentagePoints(deltaForeignRatio5d)}`
  const trendLabel = `外資持股 5 日走勢：${series
    .map((row) => `${formatDateLabel(row.date) || row.date} ${formatDrawerPercent(row.value)}`)
    .join('，')}`
  const metaParts = [
    upperLimitRatio != null ? `上限 ${formatDrawerPercent(upperLimitRatio)}` : '',
    proximity != null ? `已使用 ${formatDrawerPercent(proximity, { digits: 1 })} 空間` : '',
  ].filter(Boolean)

  return (
    <div
      className="holding-drawer-shareholding"
      data-testid="holding-drawer-shareholding-flow"
      data-state="ready"
    >
      <div className="holding-drawer-shareholding-head">
        <div>
          <div className="holding-drawer-shareholding-label">目前外資持股</div>
          <div className="num holding-drawer-shareholding-ratio">
            {formatDrawerPercent(currentForeignRatio)}
          </div>
        </div>
        <div
          className={`holding-drawer-shareholding-delta ${deltaClass}`}
          data-testid="holding-drawer-shareholding-delta"
          aria-label={deltaAriaLabel}
        >
          <span aria-hidden="true">{deltaMark}</span>
          <span>
            {deltaForeignRatio5d == null
              ? '5 日變化 —'
              : formatDrawerSignedPercentagePoints(deltaForeignRatio5d)}
          </span>
        </div>
      </div>
      <div className="holding-drawer-shareholding-sparkline" role="img" aria-label={trendLabel}>
        {series.map((row, index) => {
          const ratio = (row.value - minValue) / range
          const barHeight = Math.max(6, Math.round(8 + ratio * 48))
          return (
            <div
              className="holding-drawer-shareholding-bar-cell"
              key={`${row.date}-${index}-${row.value}`}
            >
              <span
                className="holding-drawer-shareholding-bar"
                style={{ height: `${barHeight}px` }}
              />
            </div>
          )
        })}
      </div>
      <div
        className="holding-drawer-shareholding-meta"
        data-testid="holding-drawer-shareholding-meta"
      >
        {metaParts.length > 0 ? <span>{metaParts.join(' · ')}</span> : null}
        {lastUpdated ? <span>更新 {formatDateLabel(lastUpdated) || lastUpdated}</span> : null}
      </div>
    </div>
  )
}

/**
 * @param {HoldingDetailPaneProps} props
 * @returns {unknown}
 */
export default function HoldingDetailPane(props) {
  const {
    open = false,
    detail = null,
    portfolioTotalValue = null,
    hasUnquotedHoldings = false,
    onClose = () => {},
    hiddenByFilters = false,
    onClearFilters = null,
    thesisWriteEnabled = false,
    onOpenThesisEditor = null,
    onUpdateTarget = null,
    readOnly = false,
    newsEvents = null,
    emptyCopy = null,
    exRightsLines = null,
    dailyReport = null,
    // P5 #3 (SA §10.3): viewMode drives AccuracyGate verdict on the
    // 近 7 日收盤提及 dossier surface (insider-compressed gate-and-hides).
    viewMode = 'retail',
  } = props
  // Pin drawer breakpoint to 640px to match the CSS mobile media query.
  // The default `useIsMobile()` query is 768px which causes JS-thinks-mobile
  // but CSS-still-desktop on 641-768px tablets (Codex Sprint 3 review P2).
  const isMobile = useIsMobile('(max-width: 640px)')
  // Phase 6.4 (UI spec 2026-05-18): wire 52w range so PricePositionBar in the
  // drawer can render the leftmost anchor. Hook is safe to call with null/empty
  // code (it returns range:null without fetching). Called above the early
  // return so hook order stays stable across open/close.
  const fiftyTwoWeek = useHolding52wRange(detail?.code)
  const titleId = useId()
  const panelRef = useRef(/** @type {HTMLElement | null} */ (null))
  const scrollMemoryRef = useRef({ key: '', top: 0, wasOpen: false })
  const detailReturnFocusRef = useRef(props.returnFocus)
  useLayoutEffect(() => {
    // Keep the active opening resolver across the closing render and URL-intent reset.
    if (open) detailReturnFocusRef.current = props.returnFocus
  }, [open, props.returnFocus])
  const closeButtonRef = useRef(/** @type {HTMLButtonElement | null} */ (null))
  const dragOffsetRef = useRef(0)
  const [dragState, setDragState] = useState(null)
  const [dragOffset, setDragOffset] = useState(0)
  const scrollContextKey = normalizeText(detail?.code)

  useLayoutEffect(() => {
    const memory = scrollMemoryRef.current
    if (!open || !detail || !scrollContextKey) {
      memory.wasOpen = false
      return
    }

    const panel = panelRef.current
    if (!panel) return

    const isSameOpenSession = memory.wasOpen && memory.key === scrollContextKey
    if (!isSameOpenSession) {
      memory.key = scrollContextKey
      memory.top = 0
      memory.wasOpen = true
      if (panel.scrollTop !== 0) panel.scrollTop = 0
      return
    }

    const maxTop = Math.max(0, panel.scrollHeight - panel.clientHeight)
    const nextTop = Math.min(memory.top, maxTop)
    memory.top = nextTop
    if (panel.scrollTop !== nextTop) panel.scrollTop = nextTop
  })

  useEffect(() => {
    if (!open) return undefined
    lockBodyScroll()
    return unlockBodyScroll
  }, [open])
  useOverlayIsolation({
    active: open,
    container: () => panelRef.current,
    initialFocus: () => closeButtonRef.current,
    focusVisible: true,
    trigger: () => detailReturnFocusRef.current?.(),
    restoreFocus: () => detailReturnFocusRef.current?.(),
    fallback: () => document.querySelector('[data-testid="holdings-panel-with-rail"]'),
    onEscape: onClose,
  })

  useEffect(() => {
    if (!open || !isMobile || !dragState) return undefined

    /**
     * @param {PointerEvent} event
     */
    const handlePointerMove = (event) => {
      const nextOffset = Math.max(0, event.clientY - dragState.startY)
      dragOffsetRef.current = nextOffset
      setDragOffset(nextOffset)
    }

    const handlePointerUp = () => {
      if (dragOffsetRef.current >= 90) onClose()
      setDragState(null)
      setDragOffset(0)
      dragOffsetRef.current = 0
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [dragState, isMobile, onClose, open])

  // Sprint C / B11: hook MUST be before the early-return so React's hook
  // count stays stable across `open` / `!open` toggles. The hook itself
  // gates on a non-empty code string.
  const valuationState = useHoldingValuation(detail?.code)
  const hasDossierShareholding =
    resolveShareholdingRatioSeries(detail?.shareholdingFlow?.series).length > 0
  const liveShareholding = useHoldingShareholding(
    open && !hasDossierShareholding ? detail?.code : null
  )
  const hasDossierHistoricalPerBand = Boolean(detail?.valuation?.historicalPerBand)
  const hasValuationHistory =
    Array.isArray(detail?.valuation?.valuationHistory) &&
    detail.valuation.valuationHistory.length > 0
  const liveFinancials = useHoldingFinancials(
    open && !hasDossierHistoricalPerBand && hasValuationHistory ? detail?.code : null
  )
  // newsEvents is a plain array reference whose identity changes when the
  // canonical panels context rebuilds the upstream stream, so plain
  // dependency tracking is sufficient — no per-field signal needed.
  const industryNewsItems = useMemo(() => {
    if (!detail?.code) return []
    return buildIndustryNewsItemsFromNewsEvents({
      stockCode: String(detail.code),
      stockName: String(detail.displayName || detail.name || ''),
      newsEvents,
    })
  }, [detail?.code, detail?.displayName, detail?.name, newsEvents])

  if (!open || !detail) return null

  const normalizedDetailCode = normalizeText(detail.code)
  const metrics = resolveDrawerPositionMetrics(detail, portfolioTotalValue, valuationState)
  const drawerTone = metrics.pnl == null ? 'neutral' : metrics.pnl < 0 ? 'negative' : 'positive'
  const displayName = normalizeText(detail.displayName || detail.name || detail.code) || '持倉'
  const instrumentKicker = getInstrumentKicker(detail)
  const industryLabel = normalizeText(detail.industry || detail.position?.industry)
  const pnlMetaDate = resolveDrawerMetaDate(detail)
  const pnlIndustryLabel = industryLabel || resolveInstrumentTypeLabel(detail)
  const pnlMetaText = [pnlMetaDate || '日期不明', pnlIndustryLabel].filter(Boolean).join(' · ')
  const effectivePrice = resolveDrawerEffectivePrice(detail, valuationState)
  const stalePriceSuffix =
    !hasDayQuote(detail.position) && effectivePrice.price != null
      ? formatStalePriceSuffix(effectivePrice.asOf || detail.position?.asOf)
      : ''
  const positionCells = [
    ['shares', '持有股數', formatDrawerQuantity(metrics.quantity)],
    ['market', '市值', `${formatDrawerMoney(roundDecimal(metrics.marketValue, 0))}${stalePriceSuffix}`],
    ['cost', '成本', formatDrawerPrice(metrics.cost)],
    ['price', '現價', `${formatDrawerPrice(metrics.price)}${stalePriceSuffix}`],
  ]
  // valuationState was fetched above the early-return so hook order is stable.
  const effectiveHistoricalPerBand = resolveEffectiveHistoricalPerBand(detail, liveFinancials)
  const valuationCells = resolveValuationCells(detail, valuationState, effectiveHistoricalPerBand)
  const valuationNumberLineProps = resolveValuationNumberLineProps(
    detail,
    valuationState,
    fiftyTwoWeek.range?.closeByDate,
    effectiveHistoricalPerBand
  )
  const drawerTargetInfo = resolveDrawerTargetPriceWithSource(detail, valuationState)
  const hasTargetStatistic = Boolean(readTargetEligibility(detail?.targetDossier || {}).aggregate)
  const drawerBarTargetPrice =
    drawerTargetInfo.consensus?.source === 'aggregate'
      ? null
      : drawerTargetInfo.value != null && drawerTargetInfo.value > 0
        ? drawerTargetInfo.value
        : null
  const completenessChip = resolveCompletenessChip(detail)
  const freshnessView = resolveFreshnessChipView(detail)
  const recentMentions = resolveRecentMentions(detail)
  const stockDataBoundary = resolveStockDataBoundary(detail, dailyReport)
  const latestResearch = resolveLatestResearch(detail)
  const relatedEventItems = resolveRelatedEventItems(detail)
  // P5 #3 (SA §10.3 entry point · Codex R0 design): resolve AccuracyGate
  // on the JOINED visible mention text — not raw report.aiInsight — so
  // the gate matches what users actually see in the 近 7 日收盤提及 section.
  const recentMentionsGate = resolveDetailSummaryAccuracyGate({
    summary: recentMentions
      .map((item) => item.body)
      .filter(Boolean)
      .join('\n'),
    error: detail?.aiError || '',
    viewMode,
    context: {
      code: detail?.code || null,
      name: detail?.name || detail?.displayName || null,
    },
  })
  const riskChips = resolveRiskChips(detail)
  const flowValues = resolveFlowSeries(detail.institutionalFlow?.series)
  const hasFlowData = flowValues.length > 0
  const effectiveShareholdingFlow = hasDossierShareholding
    ? detail.shareholdingFlow
    : liveShareholding.rows.length > 0
      ? buildShareholdingFlow({ finmind: { shareholding: liveShareholding.rows } })
      : null
  const shareholdingSeries = resolveShareholdingRatioSeries(effectiveShareholdingFlow?.series)
  const hasShareholdingData = shareholdingSeries.length > 0
  // Phase 6.4 R11/R12: removed unused `industryNewsParams`, `industryNewsUrl`,
  // and `handleIndustryNews` block. Never wired into any JSX —
  // `IndustryNewsCard` receives true-news items and a composer sentence separately (#1128).
  // The dossier retains event state; collection context is held by the shared runtime.
  // B3 chart deep-link · per docs/research/2026-05-12-chart-provider-deeplink.md
  // Top-1 recommendation: Yahoo 股市 technical-analysis page. 4/4 test stocks
  // (2330 / 0050 / 0061 / 702157) all resolve correctly; 702157 warrant gets
  // routed to 702157.TWO. Open new tab with noopener for security; no iframe
  // because Yahoo enforces frame-ancestors.
  const technicalChartUrl = normalizedDetailCode
    ? `https://tw.stock.yahoo.com/quote/${encodeURIComponent(normalizedDetailCode)}/technical-analysis`
    : ''
  const canOpenTechnicalChart = Boolean(technicalChartUrl)
  // PR-B (2026-05-26): kept as a no-op default handler so existing
  // tests that simulate `fireEvent.click` against the anchor still
  // run. The actual navigation now happens via the anchor's `href` +
  // `target="_blank"` — no `window.open` race. If you need to add
  // analytics, do it here without `window.open`.
  const handleOpenTechnicalChart = () => {
    if (!canOpenTechnicalChart) return
    // intentionally no window.open — anchor href handles the nav.
  }
  const canEditThesis =
    thesisWriteEnabled === true &&
    Boolean(normalizedDetailCode) &&
    typeof onOpenThesisEditor === 'function'
  const handleOpenThesisEditor = () => {
    if (!canEditThesis) return
    onOpenThesisEditor(normalizedDetailCode)
  }
  const handleClearHiddenFilters = () => {
    if (typeof onClearFilters === 'function') onClearFilters()
  }
  const handlePanelScroll = (event) => {
    const panel = event.currentTarget
    if (!open || !detail || !scrollContextKey || panel !== panelRef.current) return
    scrollMemoryRef.current = {
      key: scrollContextKey,
      top: panel.scrollTop,
      wasOpen: true,
    }
  }

  const pane = (
    <div
      className="editorial-drawer-backdrop"
      data-testid="holding-detail-pane-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        height: '100dvh',
        maxHeight: '100dvh',
        zIndex: 120,
        background: 'rgba(11,18,14,0.4)',
        display: 'flex',
        justifyContent: 'flex-end',
        alignItems: 'stretch',
      }}
    >
      <div
        className="editorial-drawer"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={isMobile ? 'holding-detail-pane-mobile' : 'holding-detail-pane-desktop'}
        onClick={(event) => event.stopPropagation()}
        onScroll={handlePanelScroll}
        style={{
          width: isMobile ? '100vw' : 'min(720px, 100vw)',
          height: '100%',
          maxHeight: '100%',
          background: 'var(--bone-soft, #FAFAF7)',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          transform: isMobile && dragOffset ? `translateY(${dragOffset}px)` : 'translateX(0)',
          animation: dragState
            ? 'none'
            : `editorial-side-drawer-in ${isMobile ? 280 : 300}ms var(--ease-out, ease-out) both`,
        }}
      >
        <div className="holding-drawer-canonical-shell">
          {isMobile ? (
            <div
              className="holding-drawer-drag-handle"
              data-testid="holding-detail-pane-drag-handle"
              onPointerDown={(event) => {
                if (event.button !== 0 && event.pointerType === 'mouse') return
                dragOffsetRef.current = 0
                setDragState({ startY: event.clientY })
                setDragOffset(0)
              }}
            />
          ) : null}

          <div className="holding-drawer-canonical-topbar">
            <div
              className="holding-drawer-canonical-topline"
              data-testid="holding-drawer-canonical-topline"
            >
              持倉詳情
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              className="holding-drawer-canonical-close"
              data-testid="holding-detail-pane-close-top"
              aria-label={`關閉 ${displayName} 詳情`}
              onClick={() => onClose()}
            >
              {isMobile ? '✕' : '關閉 ESC'}
            </button>
          </div>

          {hiddenByFilters ? (
            <div
              className="holding-drawer-risk-chip"
              data-testid="holding-drawer-hidden-filter-banner"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                marginTop: 18,
                padding: '12px 14px',
                border: '1px solid rgba(236, 102, 45, 0.24)',
                background: 'rgba(236, 102, 45, 0.08)',
                color: 'var(--ink-soft, #2a312e)',
              }}
              aria-live="polite"
            >
              <span>此股不在當前篩選</span>
              <button
                type="button"
                className="btn ghost"
                data-testid="holding-drawer-hidden-filter-clear"
                onClick={handleClearHiddenFilters}
                style={{ flexShrink: 0, padding: '8px 12px' }}
              >
                清除篩選
              </button>
            </div>
          ) : null}

          <section className="holding-drawer-canonical-identity">
            <div
              className="holding-drawer-canonical-code"
              data-testid="holding-drawer-canonical-code"
            >
              {detail.code}
            </div>
            <h2
              id={titleId}
              className="serif holding-drawer-canonical-title"
              data-testid="holding-drawer-canonical-title"
            >
              {displayName}
            </h2>
            <div
              className="holding-drawer-canonical-subkicker"
              data-testid="holding-drawer-canonical-subkicker"
            >
              {instrumentKicker}
            </div>
            <div
              className={riskChips.length > 0 ? 'holding-drawer-risk-row' : undefined}
              data-testid="holding-drawer-risk-row"
              data-chip-phase="final"
              hidden={riskChips.length === 0}
            >
              {riskChips.map((chip) => (
                <RiskChip key={chip.key} chip={chip} />
              ))}
            </div>
          </section>

          <div className="holding-drawer-divider" aria-hidden="true" />

          <section className="holding-drawer-canonical-pnl-block">
            <div className="holding-drawer-canonical-kicker">{'P&L'}</div>
            <div
              className={`holding-drawer-canonical-pnl is-${drawerTone}`}
              data-testid="holding-drawer-canonical-pnl"
            >
              {formatDrawerSignedMoney(roundDecimal(metrics.pnl, 0))}
            </div>
            <div
              className={`holding-drawer-canonical-pnl-percent is-${drawerTone}`}
              data-testid="holding-drawer-canonical-pnl-percent"
            >
              {formatDrawerSignedPercent(roundReturnPctForDisplay(metrics.pnlPct, 2))}
            </div>
            <div
              className="holding-drawer-canonical-pnl-meta"
              data-testid="holding-drawer-canonical-pnl-meta"
            >
              {pnlMetaText}
            </div>
          </section>

          <DSection caps="部位">
            <div
              className="holding-drawer-canonical-position-grid"
              data-testid="holding-drawer-canonical-position-grid"
            >
              {positionCells.map(([key, label, value]) => (
                <DCell key={key} label={label} value={value} />
              ))}
            </div>
            {Array.isArray(exRightsLines) && exRightsLines.length > 0 ? (
              <div
                className="text-xs"
                data-testid="holding-drawer-ex-rights-notes"
                style={{ color: 'var(--text-mute)', marginTop: 8, display: 'grid', gap: 4 }}
              >
                {exRightsLines.map((line, index) => (
                  <div key={`${index}-${line}`} data-testid="holding-drawer-ex-rights-note">
                    {line}
                  </div>
                ))}
              </div>
            ) : null}
            <div
              className="holding-drawer-canonical-weight"
              data-testid="holding-drawer-canonical-weight"
            >
              佔總部位{' '}
              {metrics.weightPct == null
                ? '—'
                : `${metrics.weightPct.toFixed(1)}%${hasUnquotedHoldings ? '（只算有報價的）' : ''}`}
            </div>
            <div
              className="holding-drawer-canonical-price-position"
              data-testid={`holding-drawer-price-position-${normalizedDetailCode || 'unknown'}`}
              style={{ marginTop: 16 }}
            >
              <PricePositionBar
                // Phase 6.4 R4 (Codex R3 P1 defensive guard): pass `null`
                // when cost is zero or negative. `resolveDrawerPositionMetrics`
                // preserves `0` as a finite value (intentional — holdings.test.js
                // documents gifted shares with zero cost as legitimate input),
                // but `PricePositionBar` only short-circuits on `null` cost and
                // would otherwise divide by zero → `+Infinity% 超過成本`.
                // Pre-existing in HoldingsTable's inline expanded section; not
                // fixing globally in this PR — just defending the new call-site.
                cost={metrics.cost != null && metrics.cost > 0 ? metrics.cost : null}
                currentPrice={metrics.price}
                // Phase 6.4 R7 (Codex R6 F2 fix): use strict `>= 1` via
                // `sanitizeTargetForRoundedBar`. R6 had `Math.round(x) >= 1`
                // which let 0.5-0.99 through and rendered them as `$1`
                // labels (100% display error at the boundary). The valuation
                // cell uses formatDrawerPrice (2 decimals < 10) so sub-1
                // targets still surface there with proper precision.
                targetPrice={drawerBarTargetPrice}
                low52w={fiftyTwoWeek.range?.low ?? null}
                high52w={fiftyTwoWeek.range?.high ?? null}
                rangeLabel={fiftyTwoWeek.range?.label ?? null}
                rangeSampleCount={fiftyTwoWeek.range?.sampleCount ?? null}
              />
            </div>
          </DSection>

          <DSection caps="買進理由">
            <p className="holding-drawer-thesis-text" data-testid="holding-drawer-thesis-text">
              {resolveThesisText(detail)}
            </p>
            {detail?.thesis?.expectation ? (
              <div
                className="holding-drawer-thesis-extra"
                data-testid="holding-drawer-thesis-expectation"
              >
                <div className="caps">預期</div>
                <p>{detail.thesis.expectation}</p>
              </div>
            ) : null}
            {detail?.thesis?.invalidation ? (
              <div
                className="holding-drawer-thesis-extra"
                data-testid="holding-drawer-thesis-invalidation"
              >
                <div className="caps">破壞條件</div>
                <p>{detail.thesis.invalidation}</p>
              </div>
            ) : null}
            <button
              type="button"
              className="btn ghost holding-drawer-edit-thesis"
              data-testid="holding-drawer-edit-thesis-primary"
              disabled={!canEditThesis}
              onClick={handleOpenThesisEditor}
            >
              {hasExplicitThesis(detail) ? '編輯買進理由 →' : '去寫買進理由 →'}
            </button>
          </DSection>

          <DSection caps="估值">
            {valuationNumberLineProps.usableBandCount >= 2 ? (
              <ValuationNumberLine
                perBand={valuationNumberLineProps.perBand}
                pbrBand={valuationNumberLineProps.pbrBand}
                yieldBand={valuationNumberLineProps.yieldBand}
                currentPrice={valuationNumberLineProps.currentPrice}
                targetPrice={valuationNumberLineProps.targetPrice}
                targetLabel={valuationNumberLineProps.targetLabel}
              />
            ) : null}
            <TargetReferenceRows
              holding={resolveDrawerPriceObservation(detail, valuationState)}
              dossier={{
                ...(detail.targetDossier || {}),
                position: resolveDrawerPriceObservation(detail, valuationState),
                asOf: null,
                marketAsOf: null,
              }}
              onConfirmPersonalTarget={
                !readOnly &&
                isViewModeEnabled('showPerStockDiff', viewMode) &&
                typeof onUpdateTarget === 'function'
                  ? (code, value) => onUpdateTarget(code, value, { confirmOrigin: true })
                  : null
              }
            />
            {valuationCells.length > 0 ? (
              <div
                className="holding-drawer-valuation-grid"
                data-testid="holding-drawer-valuation-grid"
              >
                {valuationCells.map((cell) => (
                  <DCell
                    key={cell.label}
                    label={cell.label}
                    value={cell.value}
                    sub={cell.sub}
                    small
                  />
                ))}
              </div>
            ) : valuationNumberLineProps.usableBandCount < 2 &&
              detail?.valuation?.targetPresence !== 'reference-only' &&
              !hasTargetStatistic ? (
              <p className="holding-drawer-empty-copy" data-testid="holding-drawer-valuation-empty">
                {EMPTY_VALUATION_COPY}
              </p>
            ) : null}
          </DSection>

          <DSection caps="資料新鮮度">
            <div
              className="holding-drawer-freshness-list"
              data-testid="holding-drawer-freshness-list"
              data-chip-phase={freshnessView.phase}
              aria-busy={freshnessView.phase === 'skeleton' ? 'true' : 'false'}
            >
              {freshnessView.phase === 'skeleton' ? (
                <>
                  <FreshnessSkeletonChip
                    completeness
                    testId="holding-drawer-completeness-skeleton"
                  />
                  {FRESHNESS_CHIP_DEFS.map((chip) => (
                    <FreshnessSkeletonChip
                      key={chip.key}
                      testId={`holding-drawer-freshness-skeleton-${chip.key}`}
                    />
                  ))}
                </>
              ) : (
                <>
                  <CompletenessChip
                    label={completenessChip.label}
                    status={completenessChip.status}
                    sub={completenessChip.sub}
                    testId="holding-drawer-completeness-chip"
                  />
                  {freshnessView.chips.map((chip) => (
                    <FreshChip
                      key={chip.key}
                      label={chip.label}
                      status={chip.status}
                      sub={chip.sub}
                      testId={`holding-drawer-freshness-chip-${chip.key}`}
                    />
                  ))}
                </>
              )}
            </div>
          </DSection>

          <DSection caps="收盤判定 / 資料邊界">
            {stockDataBoundary.row ? (
              <div
                className="holding-drawer-data-boundary"
                data-testid="holding-drawer-data-boundary"
              >
                <p
                  className="serif holding-drawer-data-boundary-verdict"
                  data-testid="holding-drawer-data-boundary-verdict"
                >
                  {stockDataBoundary.verdict}
                </p>
                {stockDataBoundary.date ? (
                  <div
                    className="holding-drawer-data-boundary-asof"
                    data-testid="holding-drawer-data-boundary-asof"
                  >
                    <AsOfLabel
                      resolvedTradingDay={stockDataBoundary.date}
                      isFallback={stockDataBoundary.isFallback}
                    />
                  </div>
                ) : null}
                {stockDataBoundary.chips.length > 0 ? (
                  <div
                    className="stock-breakdown-evidence-strip holding-drawer-data-boundary-strip"
                    data-testid="holding-drawer-data-boundary-chips"
                    aria-label="收盤判定資料邊界"
                  >
                    {stockDataBoundary.chips.map((chip) => (
                      <span
                        key={chip.key}
                        className="stock-breakdown-evidence-chip holding-drawer-data-boundary-chip"
                      >
                        {chip.text}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <p
                className="holding-drawer-empty-copy"
                data-testid="holding-drawer-data-boundary-empty"
              >
                此股本期無收盤拆解
              </p>
            )}
          </DSection>

          <DSection caps="最近幾次收盤提及">
            {recentMentionsGate ? (
              <AccuracyGateBlock
                reason={recentMentionsGate.reason}
                resource={recentMentionsGate.resource}
                context={recentMentionsGate.context}
                enableDismiss={false}
              />
            ) : recentMentions.length > 0 ? (
              <div className="holding-drawer-recent-list" data-testid="holding-drawer-recent-list">
                {recentMentions.map((item) => (
                  <div className="holding-drawer-recent-row" key={`${item.date}-${item.body}`}>
                    <div className="holding-drawer-recent-date">{item.date}</div>
                    <div className="holding-drawer-recent-body">{item.body}</div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="holding-drawer-empty-copy" data-testid="holding-drawer-recent-empty">
                {EMPTY_MENTION_COPY}
              </p>
            )}
            <div
              data-testid="holding-drawer-dossier-context"
              style={{ display: 'grid', gap: 14, marginTop: 18 }}
            >
              <div>
                <div className="holding-drawer-section-caps">最新研究</div>
                {latestResearch ? (
                  <div
                    data-testid="holding-drawer-latest-research"
                    style={{
                      marginTop: 8,
                      paddingTop: 12,
                      borderTop: '1px solid rgba(11, 18, 14, 0.06)',
                    }}
                  >
                    <div className="holding-drawer-recent-date" style={{ width: 'auto' }}>
                      {latestResearch.date}
                    </div>
                    <div className="holding-drawer-recent-body" style={{ marginTop: 6 }}>
                      <strong>{latestResearch.headline}</strong>
                      <span> · {latestResearch.summary}</span>
                      {latestResearch.source ? <span> · {latestResearch.source}</span> : null}
                    </div>
                  </div>
                ) : (
                  <p
                    className="holding-drawer-empty-copy"
                    data-testid="holding-drawer-latest-research-empty"
                  >
                    近期研究與策略腦脈絡尚未命中這檔。
                  </p>
                )}
              </div>

              <div>
                <div className="holding-drawer-section-caps">事件 / 催化因子</div>
                {relatedEventItems.length > 0 ? (
                  <div
                    className="holding-drawer-recent-list"
                    data-testid="holding-drawer-related-events"
                    style={{ marginTop: 8 }}
                  >
                    {relatedEventItems.map((event) => (
                      <div className="holding-drawer-recent-row" key={event.key}>
                        <div className="holding-drawer-recent-date">{event.date}</div>
                        <div className="holding-drawer-recent-body">
                          {event.link ? (
                            <a href={event.link} target="_blank" rel="noopener noreferrer">
                              {event.label}
                            </a>
                          ) : (
                            event.label
                          )}
                          {event.meta ? <span> · {event.meta}</span> : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p
                    className="holding-drawer-empty-copy"
                    data-testid="holding-drawer-related-events-empty"
                  >
                    尚無已配對事件或催化因子。
                  </p>
                )}
              </div>
            </div>
          </DSection>

          <DSection caps="法人動向 · 5 日">
            {hasFlowData ? (
              <FlowBars
                values={flowValues}
                total5d={detail.institutionalFlow?.total5d}
                lastUpdated={resolveFlowLastUpdated(detail.institutionalFlow)}
                windowDays={detail.institutionalFlow?.windowDays}
              />
            ) : (
              <p className="holding-drawer-empty-copy" data-testid="holding-drawer-flow-empty">
                {EMPTY_FLOW_COPY}
              </p>
            )}
          </DSection>

          <DSection caps="外資持股 · 5 日">
            {hasShareholdingData ? (
              <ShareholdingRatioTrend
                flow={effectiveShareholdingFlow}
                series={shareholdingSeries}
              />
            ) : !hasDossierShareholding && liveShareholding.status === 'loading' ? (
              <p
                className="holding-drawer-empty-copy"
                data-testid="holding-drawer-shareholding-loading"
                data-state="loading"
              >
                {LOADING_SHAREHOLDING_COPY}
              </p>
            ) : !hasDossierShareholding && liveShareholding.status === 'error' ? (
              <p
                className="holding-drawer-empty-copy"
                data-testid="holding-drawer-shareholding-error"
                data-state="error"
              >
                {ERROR_SHAREHOLDING_COPY}
              </p>
            ) : (
              <p
                className="holding-drawer-empty-copy"
                data-testid="holding-drawer-shareholding-empty"
                data-state="empty"
              >
                {EMPTY_SHAREHOLDING_COPY}
              </p>
            )}
          </DSection>

          <DSection caps="產業新聞">
            <IndustryNewsCard
              items={industryNewsItems}
              stockName={displayName}
              emptyCopy={emptyCopy}
            />
          </DSection>

          {/*
            V2 PR 3 (2026-06-01) drawer reconciliation:
            - Removed `holding-drawer-action-row` (DRAWER-SPEC §3.1 placeholder row,
              superseded by drawer.jsx canonical prototype which ends at StockNews).
            - 編輯論述 lives inside Thesis section (`holding-drawer-edit-thesis-primary`).
            - 技術線圖 kept as a single subtle inline link (BUG-010 dogfood fix:
              users rely on Yahoo chart lookup; not a broker action per spec §0.3).
          */}
          {canOpenTechnicalChart ? (
            <div
              className="holding-drawer-technical-chart-row"
              data-testid="holding-drawer-actions"
            >
              <a
                className="holding-drawer-technical-chart-link"
                data-testid="holding-drawer-technical-chart-action"
                href={technicalChartUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleOpenTechnicalChart}
                title={`${normalizedDetailCode} · 在 Yahoo 股市開啟技術線圖`}
              >
                技術線圖 ↗
              </a>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )

  if (typeof document === 'undefined' || !document.body) return pane
  return createPortal(pane, document.body)
}
