// @ts-check
/**
 * The one valuation behind every total on screen: header, dashboard, overview, holdings page.
 *
 * A holding enters a total only when it has a quote from the valuation day (the day the saved
 * quote package belongs to). Holdings without one come back in `leftOut`, so every page can say
 * how many are missing. They are never valued with the stored price: a price from an earlier
 * session would pass as current.
 */
import { aggregateHoldingMetrics, isMissingPriceLike } from './holdingDisplayMetrics.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import { formatTaipeiDate, normalizeTradingDayKey, todayStorageDate } from './datetime.js'
import { toNullableNumber } from './numericUtils.js'

const SESSION_CLOSE_TIME = 'T13:30:00+08:00'

/**
 * True only when a quote is proven to come from after the session close (or official close file).
 * Intraday reads saved before 13:30 Taipei cannot stand in as a session close later.
 *
 * @param {any} quote
 * @param {string | null} day
 * @param {any} [cache]
 * @param {{ strict?: boolean }} [options]
 */
export function isQuoteProvenClose(quote, day, cache = null, { strict = false } = {}) {
  const normalizedDay = normalizeTradingDayKey(day)
  if (!quote || !normalizedDay) return false
  if (quote.source === 'official' || quote.source === 'twse-close') return true
  const rawTimestamp = quote.fetchedAt || cache?.syncedAt || null
  if (!rawTimestamp) return !strict
  const readAt = Date.parse(String(rawTimestamp))
  const closeAt = Date.parse(`${normalizedDay}${SESSION_CLOSE_TIME}`)
  return Number.isFinite(readAt) && Number.isFinite(closeAt) && readAt >= closeAt
}

function isLiveIntradayForDay(day, now = new Date()) {
  const normalizedDay = normalizeTradingDayKey(day)
  if (!normalizedDay) return false
  const closeAt = Date.parse(`${normalizedDay}${SESSION_CLOSE_TIME}`)
  return (
    formatTaipeiDate(now) === normalizedDay && Number.isFinite(closeAt) && now.getTime() < closeAt
  )
}

/**
 * @typedef {{ day: string | null, current: boolean, exempt?: boolean, intraday?: boolean, price: number | null, change: number | null }} DayQuote
 */

/** Cash carries its own value and never has a market quote. */
export function isCashHolding(holding) {
  const code = String(holding?.code || '')
    .trim()
    .toUpperCase()
  if (code === 'CASH' || code === 'TWD') return true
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
  return /(^|\s)(cash|現金)(\s|$)/i.test(instrumentText)
}

/** @returns {(code: string) => string | null} the trading day a saved quote belongs to */
function quoteDayReader(cache, sync) {
  const prices = cache?.prices && typeof cache.prices === 'object' ? cache.prices : {}
  const packageDay = normalizeTradingDayKey(cache?.marketDate)
  const packageIsDated = Object.values(prices).some((quote) => normalizeTradingDayKey(quote?.asOf))
  const unanswered = new Set(
    sync?.status === 'failed'
      ? []
      : [...(sync?.failedCodes || []), ...(sync?.unquotedCodes || [])].map(String)
  )
  // A partial sync keeps earlier quotes in the package under the new package date, so the package
  // date alone proves nothing about a single code.
  return (code) => {
    const quote = prices[code]
    if (!quote) return null
    const ownDay = normalizeTradingDayKey(quote.asOf)
    if (ownDay) return ownDay
    // The other quotes carry their day and this one does not: it was kept from an older package.
    if (packageIsDated) return null
    // Packages saved before quotes carried a day.
    const seen = (cache?.eventQuotes?.[code] || []).find((row) => row?.price === quote.price)
    if (seen) return normalizeTradingDayKey(seen.asOf)
    return unanswered.has(code) ? null : packageDay
  }
}

/**
 * Write the trading day on each quote before it is merged into the saved package.
 *
 * @param {Record<string, any>} quotes
 * @param {Record<string, any>[]} rowSources dated price rows; the one with the same price wins
 * @param {string | null} [fallbackDay] day of a quote no row describes
 */
export function stampQuoteDays(quotes, rowSources, fallbackDay = null) {
  return Object.fromEntries(
    Object.entries(quotes || {}).map(([code, quote]) => {
      const row = rowSources.map((rows) => rows?.[code]).find((item) => item?.price === quote.price)
      const price = toNullableNumber(quote?.price)
      const referenceOnly =
        row?.priceKind === 'reference' ||
        (toNullableNumber(quote?.change) == null && toNullableNumber(quote?.yesterday) === price)
      if (referenceOnly) return [code, quote]
      const asOf = normalizeTradingDayKey(row ? row.asOf : fallbackDay)
      return [code, asOf ? { ...quote, asOf } : quote]
    })
  )
}

/** The day this row's own price belongs to, or null when that is not known. */
export function readHoldingPriceDays(holdings, cache, sync = null) {
  const dayOf = quoteDayReader(cache, sync)
  return new Map(
    (Array.isArray(holdings) ? holdings : []).map((row) => {
      const quotePrice = toNullableNumber(cache?.prices?.[row?.code]?.price)
      const sameSource = quotePrice != null && quotePrice === toNullableNumber(row?.price)
      return [row?.code, sameSource ? dayOf(row.code) : null]
    })
  )
}

/**
 * Attach the day's quote to each holding row. Display only: the rows are not written back.
 *
 * @param {unknown} holdings
 * @param {any} cache saved quote package (`marketPriceCache`)
 * @param {any} [sync] outcome of the last sync (`marketPriceSync`)
 * @returns {any[]}
 */
export function tagDayQuotes(holdings, cache, sync = null) {
  const rows = Array.isArray(holdings) ? holdings : []
  const prices = cache?.prices && typeof cache.prices === 'object' ? cache.prices : {}
  const dayOf = quoteDayReader(cache, sync)
  const day =
    normalizeTradingDayKey(cache?.marketDate) ||
    Object.keys(prices).map(dayOf).filter(Boolean).sort().at(-1) ||
    null

  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row
    if (isCashHolding(row))
      return { ...row, dayQuote: { day, current: true, exempt: true, price: null, change: null } }
    const code = String(row.code || '').trim()
    const quote = prices[code]
    const price = toNullableNumber(quote?.price)
    const change = toNullableNumber(quote?.change)
    // A session without a trade still returns yesterday's close as a reference price, with no
    // daily change. That is not a quote for the day.
    const referenceOnly = change == null && toNullableNumber(quote?.yesterday) === price
    const quoteDay = dayOf(code)
    const provenClose = !day || isQuoteProvenClose(quote, day, cache)
    const liveIntraday = Boolean(day) && !provenClose && isLiveIntradayForDay(day)
    const current =
      price != null &&
      price > 0 &&
      !referenceOnly &&
      quoteDay === day &&
      (provenClose || liveIntraday)
    return {
      ...row,
      dayQuote: {
        day,
        current,
        ...(current && liveIntraday ? { intraday: true } : {}),
        price: current ? price : null,
        change: current ? change : null,
      },
    }
  })
}

function isHeld(row) {
  const qty = toNullableNumber(row?.qty)
  return qty != null && qty > 0
}

/** Price the row with the day's quote, so no stored price, value or P&L reaches a total. */
function priceWithDayQuote(row) {
  const recompute = { value: undefined, pnl: undefined, pct: undefined, integrityIssue: undefined }
  return { ...row, ...recompute, price: row.dayQuote.price }
}

/**
 * Total up rows tagged by `tagDayQuotes`. Rows without a tag keep the price they carry.
 *
 * `missingPriceCount` / `unpricedHoldings` count every holding left out of the total, so the
 * result can replace an `aggregateHoldingMetrics` result.
 *
 * @param {unknown} rows
 */
export function summarizeDayValuation(rows) {
  const held = (Array.isArray(rows) ? rows : []).filter(isHeld)
  const priced = []
  const leftOut = []
  let day = null
  let quotableCount = 0
  let quotedCount = 0
  let intradayCount = 0
  let todayCount = 0
  let todayPnl = 0
  let priorCloseValue = 0
  let topContributor = null
  let topDrag = null

  for (const row of held) {
    const quote = /** @type {DayQuote | undefined} */ (row.dayQuote)
    day = day || quote?.day || null
    if (quote?.exempt) {
      priced.push(row)
      continue
    }
    quotableCount += 1
    const hasPrice = quote ? quote.current : !isMissingPriceLike(row)
    if (!hasPrice) {
      leftOut.push(row)
      continue
    }
    quotedCount += 1
    if (quote?.intraday) intradayCount += 1
    priced.push(quote ? priceWithDayQuote(row) : row)
    if (quote?.change == null || quote.price == null) continue

    const qty = toNullableNumber(row.qty) ?? 0
    const move = quote.change * qty
    todayCount += 1
    todayPnl += move
    priorCloseValue += Math.max(0, quote.price * qty - move)
    const mover = {
      code: String(row.code || '').trim(),
      name: row.name || String(row.code || '').trim(),
      todayPnl: move,
      pnl: move,
    }
    if (move > 0 && (!topContributor || move > topContributor.todayPnl)) topContributor = mover
    if (move < 0 && (!topDrag || move < topDrag.todayPnl)) topDrag = mover
  }

  const aggregate = aggregateHoldingMetrics([
    ...priced,
    ...leftOut.map((row) => ({ ...row, price: null, integrityIssue: 'missing-price' })),
  ])
  const nothingPriced = leftOut.length > 0 && !(aggregate.pricedValue > 0)
  // Cash has a value but no gain. On its own it must not turn an unknown P&L into 0.
  const nothingQuoted = leftOut.length > 0 && quotedCount === 0
  const hasToday = todayCount > 0

  return {
    ...aggregate,
    day,
    quotableCount,
    quotedCount,
    leftOutCount: leftOut.length,
    leftOut,
    missingPriceCount: leftOut.length,
    unpricedHoldings: leftOut,
    hasIncompleteMetrics: leftOut.length > 0,
    isIntraday: quotedCount > 0 && intradayCount === quotedCount,
    totalValue: nothingPriced ? null : aggregate.pricedValue,
    totalPnl: nothingPriced || nothingQuoted ? null : aggregate.pnl,
    totalRetPct: nothingPriced || nothingQuoted ? null : aggregate.retPct,
    today: {
      day,
      expectedCount: quotableCount,
      coveredCount: todayCount,
      isFullyCovered: quotableCount > 0 && todayCount === quotableCount,
      todayTotalPnl: hasToday ? Math.round(todayPnl) : null,
      todayRetPct: hasToday && priorCloseValue > 0 ? (todayPnl / priorCloseValue) * 100 : null,
      todayTopContributor: topContributor,
      todayTopDrag: topDrag,
      hasPriceData: hasToday,
      isStale: held.length > 0 && !hasToday,
    },
  }
}

/** Tag and total in one step, for callers that do not need the rows. */
export function readDayValuation(holdings, cache, sync = null) {
  return summarizeDayValuation(tagDayQuotes(holdings, cache, sync))
}

/** False only for a tagged row whose own price is from an earlier session. */
export function hasDayQuote(row) {
  return row?.dayQuote ? row.dayQuote.current : true
}

/**
 * The day's quotes in the shape of `dailyReport.changes`, so row lists and their total read the
 * same numbers. Null when no holding has a daily change.
 */
export function buildQuoteDayReport(rows) {
  const quoted = (Array.isArray(rows) ? rows : []).filter(
    (row) => isHeld(row) && row.dayQuote?.change != null
  )
  if (quoted.length === 0) return null
  return {
    marketDate: quoted[0].dayQuote.day,
    changes: quoted.map((row) => {
      const { price, change } = row.dayQuote
      const previousClose = price - change
      return {
        code: row.code,
        name: row.name,
        price,
        change,
        changePct: previousClose > 0 ? (change / previousClose) * 100 : null,
        todayPnl: change * (toNullableNumber(row.qty) ?? 0),
      }
    }),
  }
}

/**
 * Which source answers 「today」: the newer session wins, and quotes win a tie because every total
 * on these pages comes from them.
 */
export function quotesAnswerToday(quoteDay, reportDay) {
  const quote = normalizeTradingDayKey(quoteDay)
  if (!quote) return false
  const report = normalizeTradingDayKey(reportDay)
  return !report || quote >= report
}

/**
 * The word for the day of a number. Only quotes from today in Taipei may be called 「今天」. Any
 * other day is named by its date, with a space for the text that follows: 「12/24 」.
 *
 * @param {unknown} quoteDay
 * @param {string} [todayWord] how this sentence says today
 * @param {string} [today] YYYY-MM-DD
 */
export function quoteDayWord(quoteDay, todayWord = '今天', today = todayStorageDate()) {
  const day = normalizeTradingDayKey(quoteDay)
  if (!day) return '當天'
  return day === today ? todayWord : `${formatAsOfMonthDay(day)} `
}

/** 「17/20 檔有報價」. Empty when nothing needs a quote. */
export function formatQuoteCoverage(coveredCount, expectedCount) {
  const covered = toNullableNumber(coveredCount)
  const expected = toNullableNumber(expectedCount)
  if (covered == null || expected == null || expected <= 0) return ''
  return `${covered}/${expected} 檔有報價`
}

/** 「3 檔沒有當天報價，沒算在裡面」. Empty when nothing was left out. */
export function formatLeftOutNote(leftOutCount) {
  const count = toNullableNumber(leftOutCount)
  return count != null && count > 0 ? `${count} 檔沒有當天報價，沒算在裡面` : ''
}
