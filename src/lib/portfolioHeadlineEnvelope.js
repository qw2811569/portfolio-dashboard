// @ts-check
import { selectCompletePrices } from './priceEnvelope.js'
import {
  aggregateHoldingMetrics,
  isInvalidQtyLike,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { readDayValuation } from './dayValuation.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import {
  getSessionCloseTimestampMs,
  normalizeTradingDayKey,
  storageDateDaysAgo,
} from './datetime.js'
import { resolveLastTradingDayKey, computeTradingDayLag } from './market.js'

// The calendar chooses a target session, never the displayed price date.
export function headlineTargetSession(clock, serverToday, postCloseMinutes) {
  let day = [normalizeTradingDayKey(clock?.marketDate), normalizeTradingDayKey(serverToday)]
    .filter(Boolean)
    .sort()
    .at(-1)
  if (!day) return null
  if (day === clock?.marketDate && clock.minutes < postCloseMinutes)
    day = storageDateDaysAgo(1, new Date(`${day}T12:00:00+08:00`))
  return resolveLastTradingDayKey(day)
}

/** The header says 「收盤」, so quotes read before the close of their own session do not qualify. */
function isClosedSession(day, syncedAt, targetSession) {
  if (!day || !targetSession || day > targetSession) return false
  const readAt = Date.parse(String(syncedAt || ''))
  const closeAt = getSessionCloseTimestampMs(day)
  return Number.isFinite(readAt) && Number.isFinite(closeAt) && readAt >= closeAt
}

/**
 * Same price-date authority as `buildPortfolioHeadlineEnvelope` so the sync
 * confirmation dialog never reports 「收盤價日期尚未確認」 when the header shows 「截至 M/D」.
 *
 * @param {{
 *   holdings?: Array<Record<string, any>>,
 *   priceEvidence?: any,
 *   marketPriceCache?: any,
 *   marketPriceSync?: any,
 *   targetSession?: string | null,
 *   valuationClock?: { marketDate?: string, minutes?: number } | Date | null,
 *   fallbackCodes?: string[] | null,
 * }} [params]
 * @returns {string | null}
 */
export function resolveHeadlinePriceAsOf({
  holdings = [],
  priceEvidence = null,
  marketPriceCache = null,
  marketPriceSync = null,
  targetSession = null,
  valuationClock = null,
  fallbackCodes = null,
} = {}) {
  const rows = Array.isArray(holdings) ? holdings : []
  const codes = rows.map((row) => String(row?.code || '').trim())
  if (rows.length > 0 && codes.every(Boolean)) {
    const valuation = readDayValuation(rows, marketPriceCache, marketPriceSync, valuationClock)
    if (
      isClosedSession(valuation.day, marketPriceCache?.syncedAt, targetSession) &&
      valuation.quotedCount > 0
    ) {
      return valuation.day
    }
  }
  const envelopeCodes =
    Array.isArray(fallbackCodes) && fallbackCodes.length > 0 ? fallbackCodes : codes.filter(Boolean)
  if (envelopeCodes.length === 0) return null
  const prices = selectCompletePrices(
    priceEvidence,
    envelopeCodes,
    targetSession ? { maxAsOf: targetSession } : undefined
  )
  if (!prices?.asOf) return null
  if (targetSession && prices.asOf > targetSession) return null
  return prices.asOf
}

function coverage(complete = false, reason = 'unconfirmed', excludedCount = 0) {
  return { complete, reason, excludedCount }
}

function finish(result, targetSession) {
  const hasNumber = Number.isFinite(result.money) || Number.isFinite(result.percent)
  return {
    ...result,
    asOf: hasNumber ? result.priceAsOf : null,
    targetSession,
    fallbackLag:
      hasNumber && targetSession ? computeTradingDayLag(result.priceAsOf, targetSession) : null,
    fallback: hasNumber && targetSession ? result.priceAsOf < targetSession : null,
    freshness:
      hasNumber && targetSession
        ? result.priceAsOf < targetSession
          ? 'fallback'
          : 'fresh'
        : 'unknown',
  }
}

export function buildPortfolioHeadlineEnvelope({
  portfolioId,
  portfolio,
  priceEvidence,
  priceRead,
  marketPriceCache = null,
  marketPriceSync = null,
  targetSession,
  valuationClock = null,
}) {
  const field = portfolio?.fields?.holdings
  const selected = field?.selected
  const holdingsRead = field?.latestAttempt ?? null
  // A live read owns its outcome; persisted attempts apply before the next read.
  const priceOutcome =
    priceRead?.status && priceRead.status !== 'idle' ? priceRead : priceEvidence?.latestAttempt
  const result = {
    scope: 'portfolio',
    portfolioId,
    holdingsRevision: portfolio?.revision ?? null,
    holdingsVersion: selected?.dataVersion ?? null,
    priceVersion: null,
    priceAsOf: null,
    money: null,
    percent: null,
    costBasis: null,
    costedPnl: null,
    moneyCoverage: coverage(),
    percentCoverage: coverage(),
    priceComplete: false,
    quoteCoverage: null,
    state: 'unconfirmed',
    holdingsRead,
    priceRead: priceRead ?? null,
    // Request outcome also covers tracked watchlist/event codes. Valuation
    // coverage below independently checks only the current confirmed holdings.
    updateFailure: ['failed', 'partial'].includes(priceOutcome?.status),
    holdingsFailure: holdingsRead?.status === 'failed',
  }
  if (holdingsRead?.status === 'loading')
    return finish({ ...result, state: 'loading' }, targetSession)
  if (
    selected?.status !== 'confirmed' ||
    selected.portfolioId !== portfolioId ||
    portfolio?.portfolioId !== portfolioId
  )
    return finish(
      { ...result, state: result.holdingsFailure ? 'failed' : 'unconfirmed' },
      targetSession
    )
  // This is R2's unfiltered, confirmed effective scope, not legacy H or a request's captured codes.
  const invalidQtyRows = Array.isArray(selected.value)
    ? selected.value.filter((row) => isInvalidQtyLike(row) || typeof row?.qty === 'boolean')
    : []
  if (!Array.isArray(selected.value) || invalidQtyRows.length > 0)
    return finish(
      {
        ...result,
        state: 'unavailable',
        invalidQtyCount: invalidQtyRows.length,
        invalidQtyHoldings: invalidQtyRows.map((row) => ({
          code: String(row?.code || ''),
          name: String(row?.name || row?.code || ''),
        })),
        moneyCoverage: coverage(false, 'invalid-quantity'),
        percentCoverage: coverage(false, 'invalid-quantity'),
      },
      targetSession
    )
  const holdings = portfolio.effectiveHoldings
  if (!Array.isArray(holdings)) return finish(result, targetSession)
  if (holdings.length === 0)
    return finish({ ...result, state: 'empty', priceComplete: true }, targetSession)
  // First choice: the valuation the dashboard, overview and holdings page also print.
  const codes = holdings.map((row) => String(row.code || '').trim())
  const valuation = readDayValuation(holdings, marketPriceCache, marketPriceSync, valuationClock)
  const dayQuotesUsable =
    codes.every(Boolean) &&
    isClosedSession(valuation.day, marketPriceCache?.syncedAt, targetSession)
  const quoteCoverage = dayQuotesUsable
    ? { quotedCount: valuation.quotedCount, quotableCount: valuation.quotableCount }
    : null
  if (dayQuotesUsable && valuation.quotedCount > 0)
    return finish(
      describeValuation(
        {
          ...result,
          priceVersion: { syncedAt: marketPriceCache.syncedAt },
          // Some rows without certified proof make every attempt 「partial」. Only a failed read
          // means these quotes are older than the last attempt.
          updateFailure: priceOutcome?.status === 'failed',
          quoteCoverage,
          isIntraday: Boolean(valuation.isIntraday),
        },
        // A left-out holding is already counted there; its cost cannot block the quoted ones.
        {
          ...valuation,
          missingCostCount: valuation.missingCostHoldings.filter((row) => !isMissingPriceLike(row))
            .length,
        },
        valuation.day,
        valuation.leftOutCount === 0
      ),
      targetSession
    )

  const prices = codes.every(Boolean)
    ? selectCompletePrices(priceEvidence, codes, { maxAsOf: targetSession })
    : null
  if (!prices || !targetSession || prices.asOf > targetSession)
    return finish(
      {
        ...result,
        quoteCoverage,
        state:
          priceRead?.status === 'loading'
            ? 'loading'
            : priceRead?.status === 'failed' ||
                priceEvidence?.latestAttempt?.status === 'failed' ||
                result.holdingsFailure
              ? 'failed'
              : 'incomplete',
      },
      targetSession
    )
  // Rebuild only from current qty/cost and the selected evidence. Stored price,
  // value, pnl and pct are deliberately absent from the valuation projection.
  const aggregate = aggregateHoldingMetrics(
    holdings.map((row) => ({
      code: String(row.code || '').trim(),
      qty: row.qty,
      cost: row.cost,
      price: prices.rows[String(row.code || '').trim()].price,
    }))
  )
  return finish(
    describeValuation(
      { ...result, priceVersion: { requestId: prices.requestId, generation: prices.generation } },
      aggregate,
      prices.asOf,
      true
    ),
    targetSession
  )
}

function describeValuation(result, aggregate, asOf, priceComplete) {
  const moneyComplete = aggregate.missingCostCount === 0 && Number.isFinite(aggregate.pnl)
  const percentComplete =
    Number.isFinite(aggregate.costBasis) && Number.isFinite(aggregate.costedPnl)
  const percent = percentComplete && Number.isFinite(aggregate.retPct) ? aggregate.retPct : null
  return {
    ...result,
    priceComplete,
    priceAsOf: asOf,
    money: moneyComplete ? aggregate.pnl : null,
    percent,
    costBasis: percentComplete ? aggregate.costBasis : null,
    costedPnl: percentComplete ? aggregate.costedPnl : null,
    moneyCoverage: coverage(moneyComplete, moneyComplete ? null : 'missing-cost-or-nonfinite'),
    percentCoverage: {
      ...coverage(
        percentComplete,
        !percentComplete
          ? 'nonfinite'
          : aggregate.costBasis <= 0
            ? 'no-return-basis'
            : percent === null
              ? 'nonfinite'
              : null,
        aggregate.zeroCostCount + aggregate.missingCostCount
      ),
      zeroCostCount: aggregate.zeroCostCount,
      missingCostCount: aggregate.missingCostCount,
      hasIncompleteReturnBasis: aggregate.hasIncompleteReturnBasis,
    },
    state: moneyComplete || percent !== null ? 'available' : 'unavailable',
  }
}

/**
 * Canonical cross-portfolio aggregation for overview P&L and return %.
 *
 * Single source of truth shared by `buildPortfolioHeadlineDisplay` (Header) and
 * `usePortfolioDerivedData` (`overviewTotalPnl` -> OverviewPanel).
 *
 * - Empty portfolios (no holdings) and unquoted portfolios (0 quoted holdings) do not contribute
 *   a quote date or amounts to the sum.
 * - When active dated portfolios do not share the same quote date (`differentDates`), refuses to
 *   sum: `money = null`, `percent = null`, `moneyReason = 'different-dates'`, and returns the
 *   sorted unique real quote dates in `quoteDates`.
 * - Return % uses matched costed basis (`(costedPnl / costBasis) * 100`) only when `costBasis > 0`.
 *
 * @param {Array<{
 *   quoteDay?: string | null,
 *   money?: number | null,
 *   costBasis?: number | null,
 *   costedPnl?: number | null,
 *   isEmpty?: boolean,
 *   isUnquoted?: boolean,
 *   moneyComplete?: boolean,
 *   percentComplete?: boolean,
 * }>} items
 * @param {{ complete?: boolean }} [options]
 */
export function aggregateOverviewTotals(items = [], { complete = true } = {}) {
  const list = Array.isArray(items) ? items : []
  const dated = list.filter((item) => !item?.isEmpty && !item?.isUnquoted)
  const normalizedDates = dated.map((item) => normalizeTradingDayKey(item?.quoteDay))
  const quoteDates = [...new Set(normalizedDates.filter(Boolean))].sort()
  // At least two distinct valid trading dates are required for different-dates; null is not a date.
  const differentDates = quoteDates.length >= 2
  const sameDay = dated.length > 0 && !differentDates && normalizedDates.every(Boolean)

  const canSumMoney =
    complete &&
    sameDay &&
    dated.every((item) => item.moneyComplete !== false && Number.isFinite(item.money))
  const canSumPercent =
    complete &&
    sameDay &&
    dated.every(
      (item) =>
        item.percentComplete !== false &&
        Number.isFinite(item.costBasis) &&
        Number.isFinite(item.costedPnl)
    )

  const rawMoney = canSumMoney ? dated.reduce((sum, item) => sum + item.money, 0) : null
  const costBasis = canSumPercent ? dated.reduce((sum, item) => sum + item.costBasis, 0) : null
  const costedPnl = canSumPercent ? dated.reduce((sum, item) => sum + item.costedPnl, 0) : null
  const rawPercent = canSumPercent && costBasis > 0 ? (costedPnl / costBasis) * 100 : null
  const money = Number.isFinite(rawMoney) ? rawMoney : null
  const percent = Number.isFinite(rawPercent) ? rawPercent : null
  const priceAsOf = complete && sameDay ? normalizedDates[0] : null

  const moneyReason = !complete
    ? 'incomplete-component'
    : differentDates
      ? 'different-dates'
      : !canSumMoney
        ? 'incomplete-component'
        : money === null
          ? 'nonfinite'
          : null

  const percentReason = !complete
    ? 'incomplete-component'
    : differentDates
      ? 'different-dates'
      : !canSumPercent
        ? 'incomplete-component'
        : !Number.isFinite(costBasis) || !Number.isFinite(costedPnl)
          ? 'nonfinite'
          : costBasis <= 0
            ? 'no-return-basis'
            : percent === null
              ? 'nonfinite'
              : null

  return {
    dated,
    sameDay,
    differentDates,
    quoteDates,
    priceAsOf,
    moneyComplete: canSumMoney && money !== null,
    percentComplete: canSumPercent && Number.isFinite(costBasis) && Number.isFinite(costedPnl),
    money,
    costBasis,
    costedPnl,
    percent,
    moneyReason,
    percentReason,
  }
}

/**
 * User-facing explanation when overview portfolios do not share a single quote date.
 * Uses only real data dates (`M/D`, sorted and deduplicated), never `new Date()`,
 * and never exposes any holding code or share quantity.
 *
 * @param {unknown} quoteDates
 * @returns {string}
 */
export function formatDifferentQuoteDatesReason(quoteDates = []) {
  const days = [
    ...new Set(
      (Array.isArray(quoteDates) ? quoteDates : [])
        .map((day) => normalizeTradingDayKey(day))
        .filter(Boolean)
    ),
  ]
    .sort()
    .map((day) => formatAsOfMonthDay(day))
    .filter(Boolean)
  return days.length >= 2
    ? `各組合的報價不是同一天（${days.join('、')}），先不合計`
    : '各組合的報價不是同一天，先不合計'
}

export function buildPortfolioHeadlineDisplay({
  readings,
  activePortfolioId,
  portfolioIds = [],
  overview = false,
  marketPriceCache = null,
  marketPriceSync = null,
  targetSession,
  valuationClock = null,
}) {
  const component = (portfolioId) =>
    buildPortfolioHeadlineEnvelope({
      portfolioId,
      portfolio: readings?.byPortfolio?.[portfolioId],
      priceEvidence: readings?.priceEvidence,
      priceRead: readings?.priceRead,
      marketPriceCache,
      marketPriceSync,
      targetSession,
      valuationClock,
    })
  if (!overview) {
    const readingsActivePortfolioId = readings?.activePortfolioId ?? activePortfolioId
    const current = component(readingsActivePortfolioId)
    if (readingsActivePortfolioId === activePortfolioId) return current
    // The owner enters the destination before legacy display props commit. Do
    // not publish either portfolio's numbers while those two scopes disagree.
    return finish(
      {
        ...current,
        displayPortfolioId: activePortfolioId,
        readingsActivePortfolioId,
        state: current.holdingsFailure ? 'failed' : 'loading',
        money: null,
        percent: null,
        costBasis: null,
        costedPnl: null,
        priceComplete: false,
        quoteCoverage: null,
        priceVersion: null,
        priceAsOf: null,
        moneyCoverage: coverage(false, 'scope-transition'),
        percentCoverage: coverage(false, 'scope-transition'),
      },
      targetSession
    )
  }
  const components = [...new Set(portfolioIds)].map(component)
  // A portfolio with holdings but no quote for the day adds nothing to the sum. Its holdings are
  // still counted as left out.
  const unquoted = (item) => item.quoteCoverage?.quotedCount === 0
  const dated = components.filter((item) => item.state !== 'empty' && !unquoted(item))
  const quoteCoverage = dated.some((item) => item.quoteCoverage)
    ? components.reduce(
        (sum, item) => ({
          quotedCount: sum.quotedCount + (item.quoteCoverage?.quotedCount || 0),
          quotableCount: sum.quotableCount + (item.quoteCoverage?.quotableCount || 0),
        }),
        { quotedCount: 0, quotableCount: 0 }
      )
    : null
  const complete =
    components.length > 0 &&
    (dated.length > 0 || components.every((item) => item.state === 'empty')) &&
    components.every((item) => item.priceComplete || item.quoteCoverage)
  const totals = aggregateOverviewTotals(
    components.map((item) => ({
      quoteDay: item.priceAsOf,
      money: item.money,
      costBasis: item.costBasis,
      costedPnl: item.costedPnl,
      isEmpty: item.state === 'empty',
      isUnquoted: unquoted(item),
      moneyComplete: item.moneyCoverage.complete,
      percentComplete: item.percentCoverage.complete,
    })),
    { complete }
  )
  const { sameDay, quoteDates } = totals
  const finiteMoney = totals.money
  const finitePercent = totals.percent
  return finish(
    {
      scope: 'overview',
      portfolioId: null,
      components,
      quoteDates,
      priceComplete:
        complete &&
        (sameDay || dated.length === 0) &&
        components.every((item) => item.priceComplete),
      quoteCoverage: complete && sameDay ? quoteCoverage : null,
      priceAsOf: totals.priceAsOf,
      money: finiteMoney,
      percent: finitePercent,
      moneyCoverage: coverage(totals.moneyComplete, totals.moneyReason),
      percentCoverage: {
        ...coverage(
          totals.percentComplete,
          totals.percentReason,
          components.reduce((sum, item) => sum + item.percentCoverage.excludedCount, 0)
        ),
        zeroCostCount: components.reduce(
          (sum, item) => sum + (item.percentCoverage.zeroCostCount || 0),
          0
        ),
        missingCostCount: components.reduce(
          (sum, item) => sum + (item.percentCoverage.missingCostCount || 0),
          0
        ),
        hasIncompleteReturnBasis: components.some(
          (item) => item.percentCoverage.hasIncompleteReturnBasis
        ),
      },
      updateFailure: components.some((item) => item.updateFailure),
      holdingsFailure: components.some((item) => item.holdingsFailure),
      priceRead: readings?.priceRead ?? null,
      state: !components.length
        ? 'unconfirmed'
        : complete && !dated.length
          ? 'empty'
          : !complete
            ? components.some((item) => item.state === 'loading')
              ? 'loading'
              : components.some((item) => item.state === 'failed')
                ? 'failed'
                : components.some((item) => item.state === 'unconfirmed')
                  ? 'unconfirmed'
                  : 'incomplete'
            : totals.differentDates
              ? 'different-dates'
              : finiteMoney !== null || finitePercent !== null
                ? 'available'
                : 'unavailable',
    },
    targetSession
  )
}
