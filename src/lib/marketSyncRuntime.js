import { calculateChangePctFromPriceAndPrevClose, isCashHolding } from './dayValuation.js'
import { getInstrumentTypeKey, isLikelyWarrantByName } from './instrumentTypes.js'
import { normalizeTradingDayKey } from './datetime.js'
import { computeTradingDayLag } from './market.js'
import { parseFormattedNumber } from './numericUtils.js'

/**
 * @typedef {{ [key: string]: unknown, code?: unknown }} UnknownRecord
 *
 * @typedef {(code: string, request?: unknown) => unknown} ReadStorageValue
 *
 * @typedef {(portfolioId: string, suffix: string) => string} PfKey
 *
 * @typedef {(event: unknown) => unknown[]} GetEventStockCodes
 *
 * @typedef {{ holdings: string, watchlist: string, newsEvents: string }} PortfolioAliasToSuffix
 *
 * @typedef {{ holdings?: string, watchlist?: string, newsEvents?: string }} PortfolioAliasToSuffixPatch
 *
 * @typedef {{ id?: unknown }} PortfolioItem
 *
 * @typedef {NonNullable<Array<PortfolioItem>>} PortfolioList
 *
 * @typedef {{ holdings?: unknown, watchlist?: unknown, newsEvents?: unknown }} LiveStateLike
 *
 * @typedef {Partial<PortfolioAliasToSuffix>} PartialPortfolioAliasToSuffix
 *
 * @typedef {{
 *   portfolios?: PortfolioList,
 *   currentActivePortfolioId?: string,
 *   currentViewMode?: string,
 *   liveState?: LiveStateLike,
 *   readStorageValue?: ReadStorageValue,
 *   pfKey?: PfKey,
 *   portfolioAliasToSuffix?: PartialPortfolioAliasToSuffix,
 *   getEventStockCodes?: GetEventStockCodes,
 *   portfolioViewMode?: string,
 * }} CollectTrackedCodesOptions
 *
 * @typedef {(item: unknown) => number | null} QuoteFieldExtractor
 *
 * @typedef {Partial<{ extractBestPrice?: QuoteFieldExtractor, extractYesterday?: QuoteFieldExtractor, includeEvidence?: boolean }>} QuoteExtractOptions
 *
 * @typedef {{ price: number, yesterday: number | null, change: number | null, changePct: number | null }} QuoteSnapshot
 *
 * @typedef {{ [key: string]: QuoteSnapshot }} QuoteMap
 *
 * @typedef {{ quotes: QuoteMap, marketDate: string | null, priceRows?: Record<string, any> }} QuoteExtractResult
 *
 * @typedef {{ msgArray?: unknown[] }} TwsePayload
 */

/**
 * @param {unknown[] | ReadonlyArray<unknown>} [codes=[]]
 * @returns {string[]}
 */
export function normalizeTrackedCodes(codes = []) {
  return Array.from(
    new Set(
      (Array.isArray(codes) ? codes : []).map((code) => String(code || '').trim()).filter(Boolean)
    )
  )
}

/**
 * @param {unknown} value
 * @returns {value is UnknownRecord}
 */
function isUnknownRecord(value) {
  return value !== null && typeof value === 'object'
}

/**
 * @param {CollectTrackedCodesOptions} [options]
 * @returns {string[]}
 */
export function collectTrackedCodes({
  portfolios = [],
  currentActivePortfolioId = '',
  currentViewMode = '',
  liveState = {},
  readStorageValue = (_key) => null,
  pfKey = (_pid, suffix) => suffix,
  portfolioAliasToSuffix = {},
  getEventStockCodes = () => [],
  portfolioViewMode = 'portfolio',
} = {}) {
  const codeSet = new Set()
  const safePortfolios = Array.isArray(portfolios) ? portfolios : []
  const livePortfolioRows = isUnknownRecord(liveState)
    ? {
        holdings: Array.isArray(liveState.holdings) ? liveState.holdings : null,
        watchlist: Array.isArray(liveState.watchlist) ? liveState.watchlist : null,
        newsEvents: Array.isArray(liveState.newsEvents) ? liveState.newsEvents : null,
      }
    : { holdings: null, watchlist: null, newsEvents: null }
  const safeAlias = {
    holdings: portfolioAliasToSuffix?.holdings || '',
    watchlist: portfolioAliasToSuffix?.watchlist || '',
    newsEvents: portfolioAliasToSuffix?.newsEvents || '',
  }
  const addCode = (value) => {
    const code = String(value || '').trim()
    if (code) codeSet.add(code)
  }
  const addRows = (rows) => {
    if (!Array.isArray(rows)) return
    rows.forEach((item) => {
      if (isUnknownRecord(item) && 'code' in item && !isCashHolding(item)) {
        addCode(/** @type {UnknownRecord} */ (item)?.code)
      }
    })
  }
  const addEvents = (rows) => {
    if (!Array.isArray(rows)) return
    rows.forEach((event) => {
      getEventStockCodes(event).forEach((code) => addCode(code))
    })
  }

  safePortfolios.forEach((portfolio) => {
    const portfolioId = String(portfolio?.id || '').trim()
    const useLiveState =
      currentViewMode === portfolioViewMode && portfolioId === currentActivePortfolioId
    const holdingRows = useLiveState
      ? livePortfolioRows.holdings
      : readStorageValue(pfKey(portfolioId, safeAlias.holdings))
    const watchlistRows = useLiveState
      ? livePortfolioRows.watchlist
      : readStorageValue(pfKey(portfolioId, safeAlias.watchlist))
    const eventRows = useLiveState
      ? livePortfolioRows.newsEvents
      : readStorageValue(pfKey(portfolioId, safeAlias.newsEvents))

    addRows(holdingRows)
    addRows(watchlistRows)
    addEvents(eventRows)
  })

  return Array.from(codeSet)
}

/**
 * Collect warrant codes from holdings and watchlist rows across portfolios.
 * Uses `getInstrumentTypeKey(row) === 'warrant' || isLikelyWarrantByName(row)`.
 * Never guesses by ticker prefix; missing rows default to stock.
 */
export function collectWarrantCodes({
  portfolios = [],
  currentActivePortfolioId = '',
  currentViewMode = '',
  liveState = null,
  readStorageValue = () => null,
  pfKey = (pid, suffix) => `${pid}-${suffix}`,
  portfolioAliasToSuffix = null,
  portfolioViewMode = '',
} = {}) {
  const warrantSet = new Set()
  const safePortfolios = Array.isArray(portfolios) ? portfolios : []
  const livePortfolioRows = isUnknownRecord(liveState)
    ? {
        holdings: Array.isArray(liveState.holdings) ? liveState.holdings : null,
        watchlist: Array.isArray(liveState.watchlist) ? liveState.watchlist : null,
      }
    : { holdings: null, watchlist: null }
  const safeAlias = {
    holdings: portfolioAliasToSuffix?.holdings || '',
    watchlist: portfolioAliasToSuffix?.watchlist || '',
  }
  const addWarrantsFromRows = (rows) => {
    if (!Array.isArray(rows)) return
    rows.forEach((item) => {
      if (!isUnknownRecord(item) || !('code' in item)) return
      const code = String(/** @type {UnknownRecord} */ (item)?.code || '').trim()
      if (!code) return
      if (getInstrumentTypeKey(item) === 'warrant' || isLikelyWarrantByName(item)) {
        warrantSet.add(code)
      }
    })
  }
  safePortfolios.forEach((portfolio) => {
    const portfolioId = String(portfolio?.id || '').trim()
    const useLiveState =
      currentViewMode === portfolioViewMode && portfolioId === currentActivePortfolioId
    const holdingRows = useLiveState
      ? livePortfolioRows.holdings
      : readStorageValue(pfKey(portfolioId, safeAlias.holdings))
    const watchlistRows = useLiveState
      ? livePortfolioRows.watchlist
      : readStorageValue(pfKey(portfolioId, safeAlias.watchlist))
    addWarrantsFromRows(holdingRows)
    addWarrantsFromRows(watchlistRows)
  })
  return Array.from(warrantSet)
}

/**
 * @param {unknown[] | ReadonlyArray<unknown>} [codes=[]]
 * @param {number} [batchSize=15]
 * @returns {string[][]}
 */
export function buildTwseBatchQueries(codes = [], batchSize = 15) {
  const normalizedCodes = normalizeTrackedCodes(codes)
  const batches = []
  for (let index = 0; index < normalizedCodes.length; index += batchSize) {
    batches.push(normalizedCodes.slice(index, index + batchSize))
  }
  return batches
}

/**
 * @param {TwsePayload} payload
 * @param {QuoteExtractOptions} [options={}]
 * @returns {QuoteExtractResult}
 */
export function extractQuotesFromTwsePayload(
  payload,
  { extractBestPrice = () => null, extractYesterday = () => null, includeEvidence = false } = {}
) {
  /** @type {QuoteMap} */
  const quotes = {}
  const observedMarketDates = new Set()
  const priceRows = {}

  ;(payload?.msgArray || []).forEach((item) => {
    if (!isUnknownRecord(item)) return
    const code = String(item?.c || '').trim()
    const price = extractBestPrice(item)
    const yesterday = extractYesterday(item)
    if (!price || !code || quotes[code]) return
    // Record the market date ONLY after a quote is accepted, so a price-less row (TWSE returns
    // `z:'-'` etc. when a session has no trade) cannot contribute a date with no usable price.
    // Otherwise marketDate could be non-null while quotes is empty → a fabricated as-of for data
    // we never got (audit PR #489).
    if (item?.d) observedMarketDates.add(String(item.d))
    // TWSE mis returns the stock name in `n`. Capture it so a holding uploaded
    // without a 名稱 column (name === code, e.g. 6239 力成) can be backfilled to
    // its real name downstream — the app has no other code→name source.
    const name = String(item?.n || '').trim()
    const tradePrice = parseFormattedNumber(item?.z)
    const hasSessionTradePrice = tradePrice != null && tradePrice > 0
    const hasDailyDelta = yesterday != null && hasSessionTradePrice
    if (includeEvidence) {
      const field = ['z', 'y'].find((key) => {
        const value = parseFormattedNumber(item[key])
        return value != null && value > 0 && value === price
      })
      priceRows[code] = {
        code,
        price,
        // A y-only no-trade row carries yesterday's close; its session day is not a price day.
        asOf: hasSessionTradePrice ? normalizeTradingDayKey(item.d) : null,
        source: 'twse-mis',
        priceKind: field === 'z' ? 'intraday' : 'reference',
        evidenceVersion: 'mis:1',
      }
    }
    quotes[code] = {
      price,
      yesterday,
      // SWEEP-45: a quote with a price but no 昨收 baseline has an UNKNOWN change — emit null, not a
      // fabricated 0. market.js keeps a numeric 0 as-is (it can only null an already-null change), so
      // a `: 0` here made a missing-baseline row indistinguishable from a genuine flat day and let it
      // slip past the today-metric `change != null` gate as fake flat data. A y-only halt/no-trade
      // row may still use yesterday as a reference price, but both daily delta fields stay unknown.
      change: hasDailyDelta ? price - yesterday : null,
      changePct: hasDailyDelta ? calculateChangePctFromPriceAndPrevClose(price, yesterday) : null,
      ...(name ? { name } : {}),
    }
  })

  return {
    quotes,
    marketDate: Array.from(observedMarketDates).sort().slice(-1)[0] || null,
    ...(includeEvidence ? { priceRows } : {}),
  }
}

/**
 * Extract closes for a prior completed trading session (e.g. warrants omitted by the
 * official close snapshot) using TWSE's 3-case trading-day calendar rule:
 * 1. `d > targetSession`: accept ONLY when `d` is the very next trading day (lag === 1),
 *    using ONLY `y` (previous close); never `z`, `h`, or `o`.
 * 2. `d === targetSession`: the session already ended, so use `z` (never fall back to
 *    `y`, `h`, or `o`). When `y > 0`, compute `change = z - y` and `changePct`; otherwise
 *    leave daily delta fields null.
 * 3. `d < targetSession` or unparseable: ignore.
 * Case 1 daily delta fields stay null because `d` is the next session.
 *
 * @param {any} payload
 * @param {{ codes?: string[], targetSession?: string | null }} [options]
 * @returns {Record<string, { price: number, yesterday: number | null, change: number | null, changePct: number | null, asOf: string, name?: string }>}
 */
export function extractPreviousSessionCloseFromTwsePayload(
  payload,
  { codes = [], targetSession = null } = {}
) {
  const targetDay = normalizeTradingDayKey(targetSession)
  const wanted = new Set(
    (Array.isArray(codes) ? codes : []).map((code) => String(code || '').trim()).filter(Boolean)
  )
  const msgArray = Array.isArray(payload?.msgArray) ? payload.msgArray : []
  if (!targetDay || wanted.size === 0 || msgArray.length === 0) return {}

  const quotes = {}
  for (const item of msgArray) {
    const code = String(item?.c || '').trim()
    if (!code || !wanted.has(code) || quotes[code]) continue
    const itemDay = normalizeTradingDayKey(item?.d)
    if (!itemDay || itemDay < targetDay) continue

    const y = parseFormattedNumber(item?.y)
    let price = null
    let yesterday = null
    if (itemDay > targetDay) {
      if (computeTradingDayLag(targetDay, itemDay) !== 1) continue
      price = y != null && y > 0 ? y : null
    } else {
      const z = parseFormattedNumber(item?.z)
      price = z != null && z > 0 ? z : null
      // The row is the target day's own, so `y` is the close right before it.
      yesterday = price != null && y != null && y > 0 ? y : null
    }
    if (price == null) continue

    const name = String(item?.n || '').trim()
    quotes[code] = {
      price,
      yesterday,
      change: yesterday == null ? null : price - yesterday,
      changePct:
        yesterday == null ? null : calculateChangePctFromPriceAndPrevClose(price, yesterday),
      asOf: targetDay,
      ...(name ? { name } : {}),
    }
  }
  return quotes
}
