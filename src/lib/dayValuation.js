// @ts-check
/**
 * The one valuation behind every total on screen: header, dashboard, overview, holdings page.
 *
 * A holding enters a total only when it has a quote from the valuation day (the day the saved
 * quote package belongs to). Holdings without one come back in `leftOut`, so every page can say
 * how many are missing. They are never valued with the stored price: a price from an earlier
 * session would pass as current.
 */
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import {
  aggregateHoldingMetrics,
  isInvalidQtyLike,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { calculateHoldingMarketValue } from './holdingMath.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import {
  formatTaipeiDate,
  getSessionCloseTimestampMs,
  normalizeTradingDayKey,
  todayStorageDate,
} from './datetime.js'
import { parseFormattedNumber, roundDecimal, toNullableNumber } from './numericUtils.js'

function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : ''
}

function isReferenceOnlyQuote(quote) {
  const price = toNullableNumber(quote?.price)
  return Boolean(
    quote &&
    typeof quote === 'object' &&
    toNullableNumber(quote.change) == null &&
    price != null &&
    toNullableNumber(quote.yesterday) === price
  )
}

/**
 * Pure, idempotent legacy cache hydration. Every quote owns its own `asOf` and `fetchedAt`;
 * package-level `marketDate` / `syncedAt` may be applied only once here, using `sync` to mark
 * unanswered/unverifiable rows `unconfirmed: true` (no `asOf`, no `fetchedAt`).
 *
 * Completely undated & untimestamped `{ prices: {...} }` fixtures are returned untouched.
 *
 * @param {any} cache
 * @param {any} [sync]
 */
export function hydrateLegacyPriceCache(cache, sync = null) {
  if (!cache || typeof cache !== 'object' || !cache.prices || typeof cache.prices !== 'object') {
    return cache
  }
  const prices = cache.prices
  const entries = Object.entries(prices)
  if (entries.length === 0) return cache

  const packageDay = normalizeTradingDayKey(cache.marketDate)
  const packageSyncedAt = validTimestamp(cache.syncedAt)
  const hasOwnDates = entries.some(([, q]) => Boolean(normalizeTradingDayKey(q?.asOf)))
  const hasOwnFetchedAt = entries.some(([, q]) => Boolean(validTimestamp(q?.fetchedAt)))
  const eventQuotes =
    cache.eventQuotes && typeof cache.eventQuotes === 'object' ? cache.eventQuotes : {}
  const hasAnyEventQuotes = Object.keys(eventQuotes).length > 0

  if (!packageDay && !packageSyncedAt && !hasOwnDates && !hasOwnFetchedAt && !hasAnyEventQuotes) {
    return cache
  }

  const syncFailedAll = sync?.status === 'failed'
  const unanswered = new Set(
    syncFailedAll ? [] : [...(sync?.failedCodes || []), ...(sync?.unquotedCodes || [])].map(String)
  )
  const hasPackageDayEventQuotes = Boolean(
    packageDay &&
    Object.values(eventQuotes).some(
      (rows) =>
        Array.isArray(rows) && rows.some((row) => normalizeTradingDayKey(row?.asOf) === packageDay)
    )
  )

  let changed = false
  const nextPrices = {}
  for (const [code, quote] of entries) {
    if (!quote || typeof quote !== 'object') {
      nextPrices[code] = quote
      continue
    }
    if (quote.unconfirmed === true) {
      if (quote.asOf != null || quote.fetchedAt != null) {
        const cleaned = { ...quote }
        delete cleaned.asOf
        delete cleaned.fetchedAt
        nextPrices[code] = { ...cleaned, unconfirmed: true }
        changed = true
      } else {
        nextPrices[code] = quote
      }
      continue
    }
    const ownDay = normalizeTradingDayKey(quote.asOf)
    const ownFetchedAt = validTimestamp(quote.fetchedAt)
    const hasSource = typeof quote.source === 'string' && quote.source.trim().length > 0
    if (ownDay) {
      if (
        !ownFetchedAt &&
        !hasSource &&
        ownDay === packageDay &&
        packageSyncedAt &&
        !unanswered.has(code)
      ) {
        nextPrices[code] = { ...quote, fetchedAt: packageSyncedAt }
        changed = true
      } else {
        nextPrices[code] = quote
      }
      continue
    }
    if (unanswered.has(code)) {
      const cleaned = { ...quote }
      delete cleaned.asOf
      delete cleaned.fetchedAt
      nextPrices[code] = { ...cleaned, unconfirmed: true }
      changed = true
      continue
    }
    const seen = (Array.isArray(eventQuotes[code]) ? eventQuotes[code] : []).find(
      (row) => row?.price === quote.price
    )
    const seenDay = normalizeTradingDayKey(seen?.asOf)
    if (seenDay) {
      nextPrices[code] = {
        ...quote,
        asOf: seenDay,
        ...(!ownFetchedAt && seenDay === packageDay && packageSyncedAt
          ? { fetchedAt: packageSyncedAt }
          : {}),
      }
      changed = true
      continue
    }
    if (isReferenceOnlyQuote(quote)) {
      nextPrices[code] = quote
      continue
    }
    if (hasOwnDates || hasPackageDayEventQuotes) {
      const cleaned = { ...quote }
      delete cleaned.asOf
      delete cleaned.fetchedAt
      nextPrices[code] = { ...cleaned, unconfirmed: true }
      changed = true
      continue
    }
    if (packageDay) {
      nextPrices[code] = {
        ...quote,
        asOf: packageDay,
        ...(!ownFetchedAt && packageSyncedAt ? { fetchedAt: packageSyncedAt } : {}),
      }
      changed = true
      continue
    }
    nextPrices[code] = quote
  }

  return changed ? { ...cache, prices: nextPrices } : cache
}

/**
 * True only when a quote is proven to come from after the session close (or official close file).
 * Intraday reads saved before 13:35 Taipei cannot stand in as a session close later.
 *
 * @param {any} quote
 * @param {string | null} day
 * @param {any} [cache]
 * @param {{ strict?: boolean }} [options]
 */
export function isQuoteProvenClose(quote, day, cache = null, { strict = false } = {}) {
  const normalizedDay = normalizeTradingDayKey(day)
  if (!quote || quote.unconfirmed === true || !normalizedDay) return false
  if (quote.source === 'official' || quote.source === 'twse-close') return true
  const rawTimestamp = quote.fetchedAt || cache?.syncedAt || null
  if (!rawTimestamp) return !strict
  const readAt = Date.parse(String(rawTimestamp))
  const closeAt = getSessionCloseTimestampMs(normalizedDay)
  return Number.isFinite(readAt) && Number.isFinite(closeAt) && readAt >= closeAt
}

export function isLiveIntradayForDay(day, clock = null) {
  const normalizedDay = normalizeTradingDayKey(day)
  if (!normalizedDay) return false
  if (
    clock &&
    typeof clock === 'object' &&
    typeof clock.marketDate === 'string' &&
    typeof clock.minutes === 'number'
  ) {
    return (
      normalizeTradingDayKey(clock.marketDate) === normalizedDay &&
      clock.minutes < POST_CLOSE_SYNC_MINUTES
    )
  }
  const now = clock instanceof Date ? clock : new Date()
  const closeAt = getSessionCloseTimestampMs(normalizedDay)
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
    if (isReferenceOnlyQuote(quote)) return null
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
  const hydrated = hydrateLegacyPriceCache(cache, sync)
  const dayOf = quoteDayReader(hydrated, sync)
  return new Map(
    (Array.isArray(holdings) ? holdings : []).map((row) => {
      const quote = hydrated?.prices?.[row?.code]
      const quotePrice = toNullableNumber(quote?.price)
      const sameSource =
        quote?.unconfirmed !== true &&
        quotePrice != null &&
        quotePrice === toNullableNumber(row?.price)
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
 * @param {{ marketDate?: string, minutes?: number } | Date | null} [clock]
 * @returns {any[]}
 */
export function tagDayQuotes(holdings, cache, sync = null, clock = null) {
  const hydrated = hydrateLegacyPriceCache(cache, sync)
  const rows = Array.isArray(holdings) ? holdings : []
  const prices = hydrated?.prices && typeof hydrated.prices === 'object' ? hydrated.prices : {}
  const dayOf = quoteDayReader(hydrated, sync)
  const day =
    normalizeTradingDayKey(hydrated?.marketDate) ||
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
    const isUnconfirmed = quote?.unconfirmed === true
    const quoteDay = isUnconfirmed ? null : dayOf(code)
    const provenClose = !day || isQuoteProvenClose(quote, day, hydrated)
    const liveIntraday =
      Boolean(day) && !isUnconfirmed && !provenClose && isLiveIntradayForDay(day, clock)
    const current =
      !isUnconfirmed &&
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
  if (isInvalidQtyLike(row)) return false
  const qty = parseFormattedNumber(row?.qty)
  return qty != null && qty > 0
}

/**
 * Project a holding row onto its active same-day quote price (display/valuation only; never
 * mutates stored holdings). When `row.dayQuote.current` is true and carries a positive numeric
 * `dayQuote.price`, use that price, clear stale cached value/pnl/pct, and clear a recovered
 * `missing-price` integrity flag (while preserving `invalid-qty` / `missing-cost`).
 * Otherwise return the original row untouched.
 *
 * @param {any} row
 * @returns {any}
 */
export function applyCurrentDayQuoteToHolding(row) {
  if (!row || typeof row !== 'object') return row
  const quote = /** @type {DayQuote | undefined} */ (row.dayQuote)
  const dayPrice = quote?.current ? parseFormattedNumber(quote.price) : null
  if (!(dayPrice != null && dayPrice > 0)) return row
  return {
    ...row,
    price: dayPrice,
    value: undefined,
    pnl: undefined,
    pct: undefined,
    ...(row.integrityIssue === 'missing-price' ? { integrityIssue: null } : {}),
  }
}

/**
 * Unrounded single-holding daily P&L (`change * qty`).
 * Returns `null` when either `change` or `qty` cannot be parsed as a finite number.
 * Does not round — callers sum unrounded values and round only at final output.
 *
 * @param {unknown} change
 * @param {unknown} qty
 * @returns {number | null}
 */
export function calculateHoldingDayPnl(change, qty) {
  const parsedChange = parseFormattedNumber(change)
  const parsedQty = parseFormattedNumber(qty)
  if (parsedChange == null || parsedQty == null) return null
  const result = parsedChange * parsedQty
  return result === 0 ? 0 : result
}

/**
 * Derive daily change % from current price and previous close:
 * `((price - previousClose) / previousClose) * 100`.
 * Subtracts before dividing so e.g. previousClose=40, price=39.75 yields exact -0.625
 * instead of -0.6249999999999978. Returns `null` when either input is missing/non-numeric
 * or `previousClose <= 0`. Does not round.
 *
 * @param {unknown} price
 * @param {unknown} previousClose
 * @returns {number | null}
 */
export function calculateChangePctFromPriceAndPrevClose(price, previousClose) {
  const parsedPrice = parseFormattedNumber(price)
  const parsedPrevClose = parseFormattedNumber(previousClose)
  if (parsedPrice == null || parsedPrevClose == null || !(parsedPrevClose > 0)) return null
  const pct = ((parsedPrice - parsedPrevClose) / parsedPrevClose) * 100
  return pct === 0 ? 0 : pct
}

/**
 * Derive daily change % from current price and daily change by reversing previous close
 * (`previousClose = price - change`). Returns `null` when either input is missing/non-numeric
 * or the implied previous close is not positive. Does not round.
 *
 * @param {unknown} price
 * @param {unknown} change
 * @returns {number | null}
 */
export function calculateChangePctFromPriceAndChange(price, change) {
  const parsedPrice = parseFormattedNumber(price)
  const parsedChange = parseFormattedNumber(change)
  if (parsedPrice == null || parsedChange == null) return null
  const previousClose = parsedPrice - parsedChange
  return calculateChangePctFromPriceAndPrevClose(parsedPrice, previousClose)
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
  const allRows = Array.isArray(rows) ? rows : []
  const invalidQtyRows = allRows.filter(isInvalidQtyLike)
  const held = allRows.filter(isHeld)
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
    priced.push(quote ? applyCurrentDayQuoteToHolding(row) : row)
    if (quote?.change == null || quote.price == null) continue

    const qty = parseFormattedNumber(row.qty) ?? 0
    const move = calculateHoldingDayPnl(quote.change, qty)
    if (move == null) continue
    todayCount += 1
    todayPnl += move
    priorCloseValue += Math.max(0, calculateHoldingMarketValue(quote.price, qty) - move)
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
    ...invalidQtyRows,
  ])
  const nothingPriced =
    (leftOut.length > 0 && !(aggregate.pricedValue > 0)) ||
    (invalidQtyRows.length > 0 && priced.length === 0 && quotedCount === 0)
  // Cash has a value but no gain. On its own it must not turn an unknown P&L into 0.
  const nothingQuoted = (leftOut.length > 0 || invalidQtyRows.length > 0) && quotedCount === 0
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
    invalidQtyCount: invalidQtyRows.length,
    invalidQtyHoldings: invalidQtyRows,
    hasIncompleteMetrics: leftOut.length > 0 || invalidQtyRows.length > 0,
    isIntraday: quotedCount > 0 && intradayCount === quotedCount,
    totalValue: nothingPriced ? null : aggregate.pricedValue,
    totalPnl: nothingPriced || nothingQuoted ? null : aggregate.pnl,
    totalRetPct: nothingPriced || nothingQuoted ? null : aggregate.retPct,
    today: {
      day,
      expectedCount: quotableCount,
      coveredCount: todayCount,
      invalidQtyCount: invalidQtyRows.length,
      invalidQtyHoldings: invalidQtyRows,
      isFullyCovered:
        quotableCount > 0 && todayCount === quotableCount && invalidQtyRows.length === 0,
      todayTotalPnl: hasToday ? roundDecimal(todayPnl, 0) : null,
      todayRetPct: hasToday && priorCloseValue > 0 ? (todayPnl / priorCloseValue) * 100 : null,
      todayTopContributor: topContributor,
      todayTopDrag: topDrag,
      hasPriceData: hasToday,
      isStale: held.length > 0 && !hasToday,
    },
  }
}

/** Tag and total in one step, for callers that do not need the rows. */
export function readDayValuation(holdings, cache, sync = null, clock = null) {
  return summarizeDayValuation(tagDayQuotes(holdings, cache, sync, clock))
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
      return {
        code: row.code,
        name: row.name,
        price,
        change,
        changePct: calculateChangePctFromPriceAndChange(price, change),
        todayPnl: calculateHoldingDayPnl(change, row.qty),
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

/** 「3 檔沒有當天報價，沒算在裡面」or「2 檔股數讀不到，沒算在裡面」. Empty when nothing was left out. */
export function formatLeftOutNote(leftOutCount, invalidQtyCount = 0) {
  const missing = toNullableNumber(leftOutCount)
  const invalidQty = toNullableNumber(invalidQtyCount)
  const parts = []
  if (missing != null && missing > 0) parts.push(`${missing} 檔沒有當天報價`)
  if (invalidQty != null && invalidQty > 0) parts.push(`${invalidQty} 檔股數讀不到`)
  return parts.length > 0 ? `${parts.join('、')}，沒算在裡面` : ''
}

/** 「1 檔股數讀不到，沒算在裡面」. Empty when every row has a valid qty. */
export function formatInvalidQtyNote(invalidQtyCountOrHoldings) {
  const count = Array.isArray(invalidQtyCountOrHoldings)
    ? invalidQtyCountOrHoldings.length
    : toNullableNumber(invalidQtyCountOrHoldings)
  return count != null && count > 0 ? `${count} 檔股數讀不到，沒算在裡面` : ''
}

/**
 * 給分析用：只留 day 那天真的收盤的價，其他檔的價格、市值、漲跌都拿掉。跟畫面同一個 tagDayQuotes。
 */
export function selectDayCloses(holdings, priceMap, day) {
  const rows = tagDayQuotes(holdings, { marketDate: day, prices: priceMap || {} })
  const stocks = rows.filter((row) => isHeld(row) && !row.dayQuote?.exempt)
  const closed = new Set(
    stocks.filter((row) => row.dayQuote.current && !row.dayQuote.intraday).map((row) => row.code)
  )
  return {
    day,
    closeCount: closed.size,
    stockCount: stocks.length,
    priceMap: Object.fromEntries(
      Object.entries(priceMap || {}).filter(([code]) => closed.has(code))
    ),
    holdings: (Array.isArray(holdings) ? holdings : []).map((row) =>
      closed.has(row.code) || isCashHolding(row)
        ? row
        : { ...row, price: null, value: null, pnl: null, pct: null }
    ),
  }
}
