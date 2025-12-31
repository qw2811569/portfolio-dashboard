import { normalizeFinancialStatementRows, quarterFromDate } from '../finmindPeriodUtils.js'
import { fetchCustomFinMindRawDataset, fetchFinMindRawDataset } from './finmindAdapter.js'
import { computeHistoricalPerBand, resolveValuationBandPosition } from '../valuationEngine.js'
import { storageDateDaysAgo } from '../datetime.js'
import { toNullableNumber } from '../numericUtils.js'

const DEFAULT_PER_DAYS = 5 * 365
const DEFAULT_FINANCIAL_DAYS = 730
const DEFAULT_PRICE_DAYS = 45
const DEFAULT_FINMIND_TIMEOUT_MS = 20000
const DEFAULT_TIMEOUT_RETRIES = 1
const DEFAULT_RETRY_DELAY_MS = 250
const SHIOAJI_CURRENT_PRICE_SOURCE = 'shioaji'
const FINMIND_CURRENT_PRICE_SOURCE = 'finmind:TaiwanStockPrice'
const SHIOAJI_RAW_BASIS = 'shioaji-raw'
const FINMIND_CLOSE_RAW_BASIS = 'finmind-close-raw'

// Cache keys include startDate. Bucket an exact minimum lookback to the first
// day of its month: callers on adjacent days share one key, while the request
// always covers at least the promised 1825/730/45-day window (never less).
function stableWindowStartDate(days, now = new Date()) {
  const exactStartDate = storageDateDaysAgo(days, now)
  return `${exactStartDate.slice(0, 7)}-01`
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function sortByDateDesc(rows = []) {
  return [...rows].sort((left, right) =>
    String(right?.date || '').localeCompare(String(left?.date || ''))
  )
}

function normalizeDateKey(value) {
  const normalized = String(value || '').trim()
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return ''
  return `${match[1]}-${match[2]}-${match[3]}`
}

function isComparableCurrentPriceBasis(value) {
  const basis = String(value || '').trim()
  return basis === SHIOAJI_RAW_BASIS || basis === FINMIND_CLOSE_RAW_BASIS
}

function parseQuarterId(quarterId) {
  const match = String(quarterId || '').match(/^(\d{4})Q([1-4])$/)
  if (!match) return null
  return {
    year: Number(match[1]),
    quarter: Number(match[2]),
  }
}

function formatQuarterId({ year, quarter }) {
  return `${year}Q${quarter}`
}

function previousQuarter({ year, quarter }) {
  if (quarter > 1) return { year, quarter: quarter - 1 }
  return { year: year - 1, quarter: 4 }
}

function quarterSortValue({ year, quarter }) {
  return year * 4 + quarter
}

function pivotStatementRows(rows = []) {
  const byDate = new Map()

  for (const row of Array.isArray(rows) ? rows : []) {
    const date = String(row?.date || '').trim()
    const type = String(row?.type || row?.origin_name || '').trim()
    const value = toNullableNumber(row?.value)
    if (!date || !type || value == null) continue

    if (!byDate.has(date)) byDate.set(date, { date })
    byDate.get(date)[type] = value
  }

  return sortByDateDesc(Array.from(byDate.values()))
}

export function selectMonthlyPerHistory(rows = []) {
  const monthly = new Map()
  const sorted = sortByDateDesc(rows)

  for (const row of sorted) {
    const date = String(row?.date || '').trim()
    const per = toNullableNumber(row?.PER ?? row?.per)
    if (!date || per == null) continue

    const monthKey = date.slice(0, 7)
    if (monthly.has(monthKey)) continue

    monthly.set(monthKey, {
      date,
      per,
    })
  }

  return Array.from(monthly.values())
}

/**
 * How far behind `now` the newest TTM quarter may sit before the sum stops being "trailing twelve
 * months" in any useful sense. Taiwan filings land ~45 days after quarter end, and one skipped
 * publication is survivable, so the bound is generous — it exists to reject data from another
 * business cycle, not to enforce punctuality.
 */
const MAX_TTM_QUARTERS_BEHIND = 4

/**
 * @param {Date} now
 * @returns {{year: number, quarter: number}}
 */
function quarterOf(now) {
  return { year: now.getFullYear(), quarter: Math.floor(now.getMonth() / 3) + 1 }
}

/**
 * @param {any[]} [financialRows]
 * @param {{ now?: Date|null }} [options] `now` opts INTO the recency bound; omit it and the sum
 *   behaves as before (callers that genuinely want a historical TTM keep working).
 */
export function computeEpsTTM(financialRows = [], { now = null } = {}) {
  const quarters = new Map()

  for (const row of Array.isArray(financialRows) ? financialRows : []) {
    const quarter = String(row?.quarter || quarterFromDate(row?.date)).trim()
    const parsed = parseQuarterId(quarter)
    if (!parsed || quarters.has(quarter)) continue
    quarters.set(quarter, {
      parsed,
      eps: toNullableNumber(row?.EPS),
    })
  }

  let latest = null
  for (const [quarter, entry] of quarters.entries()) {
    if (!latest || quarterSortValue(entry.parsed) > quarterSortValue(latest.parsed)) {
      latest = { quarter, ...entry }
    }
  }

  if (!latest) return null

  // RECENCY (finding #146): the walk below already refuses a GAP, but four consecutive quarters
  // from 2019 pass it just as cleanly as four from this year — and the caller stamps the result
  // with today's date. Reject the stale case here, at the point that knows which quarter is newest.
  if (now instanceof Date && Number.isFinite(now.getTime())) {
    const behind = quarterSortValue(quarterOf(now)) - quarterSortValue(latest.parsed)
    if (behind > MAX_TTM_QUARTERS_BEHIND) return null
  }

  const epsValues = []
  let current = latest.parsed
  for (let index = 0; index < 4; index += 1) {
    const quarter = formatQuarterId(current)
    const entry = quarters.get(quarter)
    if (!entry || entry.eps == null) return null
    epsValues.push(entry.eps)
    current = previousQuarter(current)
  }

  return Number(epsValues.reduce((sum, value) => sum + value, 0).toFixed(6))
}

function extractLatestClosePriceEntry(priceRows = [], { date = null } = {}) {
  const expectedDate = normalizeDateKey(date)
  for (const row of sortByDateDesc(priceRows)) {
    const rowDate = normalizeDateKey(row?.date)
    if (expectedDate && rowDate !== expectedDate) continue
    const close = toNullableNumber(row?.close ?? row?.close_price)
    if (close != null && close > 0) {
      return {
        price: close,
        date: rowDate || null,
      }
    }
  }

  return null
}

export function extractLatestClosePrice(priceRows = [], options = {}) {
  return extractLatestClosePriceEntry(priceRows, options)?.price ?? null
}

function createCurrentPriceResolution({
  code,
  currentPrice,
  source,
  basis,
  asOf,
  requestedDate,
  resolvedDate,
  degraded = false,
  degradedReason = null,
  missingCodes = [],
  fallbackAttempted = false,
}) {
  const normalizedBasis = basis || null
  const basisComparable =
    currentPrice != null && asOf && resolvedDate && asOf === resolvedDate
      ? isComparableCurrentPriceBasis(normalizedBasis)
      : false
  const resolvedDegraded = Boolean(degraded || (currentPrice != null && !basisComparable))
  const resolvedReason =
    degradedReason ||
    (currentPrice != null && !basisComparable ? 'current-price-not-comparable' : null)

  return {
    currentPrice,
    currentPriceSource: source || null,
    currentPriceBasis: normalizedBasis,
    currentPriceAsOf: asOf || null,
    basisComparable,
    pricing: {
      currentPriceSource: source || null,
      currentPriceBasis: normalizedBasis,
      currentPriceAsOf: asOf || null,
      requestedDate: requestedDate || null,
      resolvedDate: resolvedDate || null,
      basisComparable,
      degraded: resolvedDegraded,
      degradedReason: resolvedReason,
      missingCodes,
      fallbackAttempted,
      fallbackSameDateOnly: Boolean(resolvedDate),
      code: String(code || '').trim() || null,
    },
  }
}

function resolveCurrentPrice({ code, priceRows, currentPriceQuote, resolvedDate, requestedDate }) {
  const normalizedCode = String(code || '').trim()
  const normalizedResolvedDate = normalizeDateKey(resolvedDate)
  const normalizedRequestedDate = normalizeDateKey(requestedDate)
  const quotePrice = toNullableNumber(currentPriceQuote?.price ?? currentPriceQuote?.close)
  const quoteAsOf = normalizeDateKey(
    currentPriceQuote?.asOf ?? currentPriceQuote?.date ?? normalizedResolvedDate
  )
  const quoteBasis = String(currentPriceQuote?.basis || '').trim() || SHIOAJI_RAW_BASIS
  const quoteSource = String(currentPriceQuote?.source || '').trim() || SHIOAJI_CURRENT_PRICE_SOURCE
  const hasStaleShioajiQuote =
    quotePrice != null &&
    quotePrice > 0 &&
    normalizedResolvedDate &&
    quoteAsOf &&
    quoteAsOf !== normalizedResolvedDate

  if (
    quotePrice != null &&
    quotePrice > 0 &&
    (!normalizedResolvedDate || quoteAsOf === normalizedResolvedDate)
  ) {
    return createCurrentPriceResolution({
      code: normalizedCode,
      currentPrice: quotePrice,
      source: quoteSource,
      basis: quoteBasis,
      asOf: quoteAsOf || normalizedResolvedDate || null,
      requestedDate: normalizedRequestedDate,
      resolvedDate: normalizedResolvedDate,
    })
  }

  const fallbackEntry = normalizedResolvedDate
    ? extractLatestClosePriceEntry(priceRows, { date: normalizedResolvedDate })
    : !currentPriceQuote
      ? extractLatestClosePriceEntry(priceRows)
      : null

  if (fallbackEntry?.price != null) {
    return createCurrentPriceResolution({
      code: normalizedCode,
      currentPrice: fallbackEntry.price,
      source: FINMIND_CURRENT_PRICE_SOURCE,
      basis: FINMIND_CLOSE_RAW_BASIS,
      asOf: fallbackEntry.date || normalizedResolvedDate || null,
      requestedDate: normalizedRequestedDate,
      resolvedDate: normalizedResolvedDate || fallbackEntry.date || null,
      degraded: Boolean(normalizedResolvedDate),
      degradedReason: normalizedResolvedDate ? 'missing-shioaji-close' : null,
      fallbackAttempted: Boolean(normalizedResolvedDate),
    })
  }

  return createCurrentPriceResolution({
    code: normalizedCode,
    currentPrice: null,
    source: null,
    basis: null,
    asOf: null,
    requestedDate: normalizedRequestedDate,
    resolvedDate: normalizedResolvedDate,
    degraded: Boolean(normalizedResolvedDate || currentPriceQuote),
    degradedReason: hasStaleShioajiQuote
      ? 'stale-shioaji-close'
      : normalizedResolvedDate
        ? 'missing-current-price'
        : null,
    missingCodes: normalizedCode ? [normalizedCode] : [],
    fallbackAttempted: Boolean(normalizedResolvedDate),
  })
}

function isTimeoutError(error) {
  // safe-error-render: internal timeout classifier, never rendered directly
  return error?.name === 'TimeoutError' || /timeout/i.test(String(error?.message || ''))
}

async function runFinMindRequest(task, { retries = DEFAULT_TIMEOUT_RETRIES } = {}) {
  let attempt = 0

  while (true) {
    try {
      return await task()
    } catch (error) {
      if (!isTimeoutError(error) || attempt >= retries) {
        throw error
      }

      attempt += 1
      await sleep(DEFAULT_RETRY_DELAY_MS)
    }
  }
}

export async function fetchFinMindValuationInputs(
  code,
  {
    now = new Date(),
    forceFresh = false,
    perFetcher = fetchCustomFinMindRawDataset,
    rawDatasetFetcher = fetchFinMindRawDataset,
    currentPriceQuote = null,
    currentPriceResolvedDate = null,
    currentPriceRequestedDate = null,
  } = {}
) {
  const perStartDate = stableWindowStartDate(DEFAULT_PER_DAYS, now)
  const financialStartDate = stableWindowStartDate(DEFAULT_FINANCIAL_DAYS, now)
  const priceStartDate = stableWindowStartDate(DEFAULT_PRICE_DAYS, now)

  const [perRows, financialStatementRows, revenueRows, priceRows] = await Promise.all([
    runFinMindRequest(() =>
      perFetcher(
        'TaiwanStockPER',
        {
          code,
          startDate: perStartDate,
        },
        { forceFresh, timeoutMs: DEFAULT_FINMIND_TIMEOUT_MS }
      )
    ),
    runFinMindRequest(() =>
      rawDatasetFetcher(
        'financials',
        code,
        { startDate: financialStartDate },
        { forceFresh, timeoutMs: DEFAULT_FINMIND_TIMEOUT_MS }
      )
    ),
    runFinMindRequest(() =>
      rawDatasetFetcher(
        'revenue',
        code,
        { startDate: financialStartDate },
        { forceFresh, timeoutMs: DEFAULT_FINMIND_TIMEOUT_MS }
      )
    ),
    runFinMindRequest(() =>
      perFetcher(
        'TaiwanStockPrice',
        {
          code,
          startDate: priceStartDate,
        },
        { forceFresh, timeoutMs: DEFAULT_FINMIND_TIMEOUT_MS }
      )
    ),
  ])

  const perHistory = selectMonthlyPerHistory(perRows)
  const normalizedFinancialRows = normalizeFinancialStatementRows(
    pivotStatementRows(financialStatementRows),
    revenueRows
  )
  const epsTTM = computeEpsTTM(normalizedFinancialRows)
  const currentPriceMeta = resolveCurrentPrice({
    code,
    priceRows,
    currentPriceQuote,
    resolvedDate: currentPriceResolvedDate,
    requestedDate: currentPriceRequestedDate,
  })

  return {
    perHistory,
    epsTTM,
    currentPrice: currentPriceMeta.currentPrice,
    currentPriceMeta,
    financialRows: normalizedFinancialRows,
  }
}

export async function fetchHistoricalPerBandValuation(
  code,
  {
    now = new Date(),
    forceFresh = false,
    perFetcher = fetchCustomFinMindRawDataset,
    rawDatasetFetcher = fetchFinMindRawDataset,
    currentPriceQuote = null,
    currentPriceResolvedDate = null,
    currentPriceRequestedDate = null,
  } = {}
) {
  const inputs = await fetchFinMindValuationInputs(code, {
    now,
    forceFresh,
    perFetcher,
    rawDatasetFetcher,
    currentPriceQuote,
    currentPriceResolvedDate,
    currentPriceRequestedDate,
  })

  const valuation = computeHistoricalPerBand(code, {
    perHistory: inputs.perHistory,
    epsTTM: inputs.epsTTM,
  })

  const currentPriceMeta = inputs.currentPriceMeta || {}
  const positionInBand =
    inputs.currentPrice != null && currentPriceMeta.basisComparable
      ? resolveValuationBandPosition(inputs.currentPrice, valuation)
      : null

  return {
    code: String(code || '').trim(),
    computedAt: now.toISOString(),
    ...valuation,
    epsTTM: inputs.epsTTM,
    currentPrice: inputs.currentPrice,
    currentPriceSource: currentPriceMeta.currentPriceSource || null,
    currentPriceBasis: currentPriceMeta.currentPriceBasis || null,
    currentPriceAsOf: currentPriceMeta.currentPriceAsOf || null,
    basisComparable: Boolean(currentPriceMeta.basisComparable),
    pricing: currentPriceMeta.pricing || null,
    degradedReason: currentPriceMeta.pricing?.degradedReason || null,
    positionInBand,
  }
}
