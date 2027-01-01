// @ts-check
import { captureChipsRawObservation, attachChipsRawObservation } from '../chipsCoreObservation.js'
import { fetchInstitutionalInvestorsDeduped } from '../../../api/_lib/twse-market-data.js'
import {
  acquireOfficialDailySlot,
  releaseOfficialDailySlot,
} from '../../../api/_lib/twse-official-daily-limiter.js'
import {
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
} from './sourceAdapter.js'
import {
  enumerateCalendarDaysIso,
  fetchFinMindFallbackRows,
  isCommonStockCode,
  isWithinRequestedRange,
  normalizeOfficialDate,
  normalizeStockCode,
  officialFallbackReason,
  parseNullableNumber,
  postTpexJson,
  resolveQueryDate,
  sortByDateDesc,
  withOfficialProvenance,
} from './twseOfficialUtils.js'

// -----------------------------------------------------------------------
// Wave 2 (Codex Round 12 LGTM v4): TPEx insti/dailyTrade all-stock
// singleflight + short-TTL memory cache + process-wide official daily
// limiter.
//
// Pre-Wave 2 `fetchOtcInstitutionalSingleDay(stockCode, queryDate)`
// fetched the TPEx daily payload (all OTC stocks for that date) and
// immediately filtered by stockCode. Two OTC holdings requesting the
// same date triggered TWO upstream TPEx calls fetching identical
// all-stock payloads.
//
// Wave 2 splits the all-stock fetch+normalize from the per-stock
// filter so the singleflight key is `date`, not `code:date`. Each
// caller still applies its own stockCode filter at the call site.
//
// **Critical placement (Codex Round 4 catch).** singleflight MUST be
// at the all-stock layer, not at the per-stock-filtered function.
// Otherwise the second OTC stock would `await` a promise that returns
// rows filtered to the first stock's code.
//
// Identity guard + clock injection mirror T86 design (see
// `api/_lib/twse-market-data.js` Wave 2 docstring).
// -----------------------------------------------------------------------

const TPEX_INSTI_TTL_MS = 60_000

/** @typedef {Array<Array<unknown>>} TpexAllStockRows */
/** @typedef {{ rows: TpexAllStockRows, payloadDate: string }} TpexDailyPayload */
/** @type {Map<string, Promise<TpexDailyPayload>>} */
const inFlightTpexInsti = new Map()
/** @type {Map<string, { rows: TpexAllStockRows, payloadDate: string, expiresAt: number }>} */
const tpexInstiCache = new Map()

/** @returns {number} */
let tpexClockNow = () => Date.now()

/**
 * Fetch the TPEx insti/dailyTrade all-stock daily payload for the
 * given date with process-wide concurrency limit + singleflight +
 * short-TTL memory cache. Callers MUST apply their own stockCode
 * filter on the returned all-stock rows.
 *
 * @param {string} queryDate ISO `YYYY-MM-DD`
 * @param {{ priority?: 'active' | 'normal' } & Record<string, unknown>} [options]
 * @returns {Promise<{ rows: TpexAllStockRows, payloadDate: string }>}
 */
async function fetchTpexInstiDailyAllStock(queryDate, options = {}) {
  const key = queryDate.replace(/-/g, '')

  const cached = tpexInstiCache.get(key)
  if (cached && cached.expiresAt > tpexClockNow()) {
    return { rows: cached.rows, payloadDate: cached.payloadDate }
  }

  const existing = inFlightTpexInsti.get(key)
  if (existing) {
    return existing
  }

  const { priority } = /** @type {{ priority?: 'active' | 'normal' }} */ (options) || {}

  let promise
  promise = (async () => {
    await acquireOfficialDailySlot({ priority })
    try {
      const payload = await postTpexJson(
        'insti/dailyTrade',
        {
          date: key,
          type: 'Daily',
          sect: 'AL',
        },
        options
      )
      const table = Array.isArray(payload?.tables) ? payload.tables[0] : null
      let rows = Array.isArray(table?.data) ? /** @type {TpexAllStockRows} */ (table.data) : []
      const payloadDate = normalizeOfficialDate(table?.date || payload?.date) || queryDate
      const rawDate = normalizeOfficialDate(table?.date || payload?.date)
      const valid =
        rawDate &&
        Array.isArray(table?.data) &&
        (!table?.date ||
          !payload?.date ||
          normalizeOfficialDate(table.date) === normalizeOfficialDate(payload.date)) &&
        rows.every(
          (row) =>
            Array.isArray(row) &&
            row.length === 24 &&
            row.every((cell) => typeof cell === 'string' || Number.isFinite(cell))
        )
      const observation = valid
        ? captureChipsRawObservation('tpex', rawDate, 'tpex:institutional')
        : null
      rows = rows.map((row) =>
        Array.isArray(row) ? attachChipsRawObservation([...row], observation) : row
      )
      const envelope = { rows, payloadDate }
      tpexInstiCache.set(key, { ...envelope, expiresAt: tpexClockNow() + TPEX_INSTI_TTL_MS })
      return envelope
    } finally {
      releaseOfficialDailySlot()
      if (inFlightTpexInsti.get(key) === promise) inFlightTpexInsti.delete(key)
    }
  })()
  inFlightTpexInsti.set(key, promise)
  return promise
}

/** Test-only reset of TPEx singleflight + cache state. */
export function _resetTpexInstiCacheForTest() {
  inFlightTpexInsti.clear()
  tpexInstiCache.clear()
}

/**
 * Test-only clock injection for TTL hit/expire tests. Pass `null`
 * to restore the default `Date.now` clock.
 *
 * @param {(() => number) | null} fn
 */
export function _setTpexInstiClockForTest(fn) {
  tpexClockNow = fn || (() => Date.now())
}

export const _TPEX_INSTI_TTL_MS_FOR_TEST = TPEX_INSTI_TTL_MS

// -----------------------------------------------------------------------
// Wave 3 (Codex Round 12 LGTM v4): bounded range fan-out.
//
// Pre-Wave 3 `fetchListedInstitutional` / `fetchOtcInstitutional`
// enumerated days and `await`-ed each one sequentially. A 20-day
// range took ~30s wall-clock.
//
// B8 R2: range reads use bounded all-settled semantics, matching
// shareholding. A transient failure for one date must not erase every
// successful date or route the whole range to FinMind. Rejections are
// retained as exact per-date errors and mark the result partial.
// -----------------------------------------------------------------------

const RANGE_FAN_OUT_CONCURRENCY = 4

/**
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} task
 * @returns {Promise<Array<PromiseSettledResult<R>>>}
 */
async function mapLimitSettled(items, limit, task) {
  /** @type {Array<PromiseSettledResult<R>>} */
  const results = new Array(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, limit), items.length || 1)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++
      if (index >= items.length) return
      try {
        results[index] = { status: 'fulfilled', value: await task(items[index], index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

function collectRangeErrors(days, dayResults) {
  const errors = []
  for (let index = 0; index < dayResults.length; index += 1) {
    const result = dayResults[index]
    if (result?.status !== 'rejected') continue
    errors.push({
      date: days[index],
      reason: normalizeFallbackReason(result.reason) || 'official-failed',
    })
  }
  return errors
}

function normalizeMarket(value = '') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function normalizeTwseInstitutionalRow(row = {}) {
  const date = normalizeOfficialDate(row.date)
  const code = normalizeStockCode(row.code)
  if (!date || !code) return null

  const foreign = parseNullableNumber(row.foreignNet)
  const investment = parseNullableNumber(row.investmentTrustNet)
  const dealer = parseNullableNumber(row.dealerNet)

  return attachChipsRawObservation(
    {
      date,
      code,
      stock_id: code,
      stockName: row.name || row.shortName || null,
      foreign,
      foreignBuy: parseNullableNumber(row.foreignBuy),
      foreignSell: parseNullableNumber(row.foreignSell),
      investment,
      investmentTrust: investment,
      investmentBuy: parseNullableNumber(row.investmentTrustBuy),
      investmentSell: parseNullableNumber(row.investmentTrustSell),
      dealer,
      dealerBuy: parseNullableNumber(row.dealerBuy),
      dealerSell: parseNullableNumber(row.dealerSell),
      dealerSelfNet: parseNullableNumber(row.dealerSelfNet),
      dealerHedgeNet: parseNullableNumber(row.dealerHedgeNet),
      total: parseNullableNumber(row.totalNet),
    },
    row.coreObservation
  )
}

function normalizeTpexInstitutionalRow(row = [], date = '') {
  const normalizedDate = normalizeOfficialDate(date)
  const code = normalizeStockCode(row?.[0])
  if (!normalizedDate || !code) return null

  // Raw TPEx insti/dailyTrade probe (2026-11-10, 12-23, 12-30, 12-31) showed 0
  // blank/'--' numeric cells and '0' for untraded sides; blank/'--'/'—' stays
  // null for downstream completeness checks in institutionalUnits.js / aggregate.js.
  const foreign = parseNullableNumber(row[10])
  const investment = parseNullableNumber(row[13])
  const dealer = parseNullableNumber(row[22])

  return attachChipsRawObservation(
    {
      date: normalizedDate,
      code,
      stock_id: code,
      stockName: String(row[1] || '').trim() || null,
      foreign,
      foreignBuy: parseNullableNumber(row[8]),
      foreignSell: parseNullableNumber(row[9]),
      foreignExDealerNet: parseNullableNumber(row[4]),
      foreignDealerNet: parseNullableNumber(row[7]),
      investment,
      investmentTrust: investment,
      investmentBuy: parseNullableNumber(row[11]),
      investmentSell: parseNullableNumber(row[12]),
      dealer,
      dealerBuy: parseNullableNumber(row[20]),
      dealerSell: parseNullableNumber(row[21]),
      dealerSelfNet: parseNullableNumber(row[16]),
      dealerHedgeNet: parseNullableNumber(row[19]),
      total: parseNullableNumber(row[23]),
    },
    row.coreObservation
  )
}

function dedupeInstitutionalRowsByDate(rows = []) {
  const byDate = new Map()
  for (const row of rows) {
    const date = normalizeOfficialDate(row?.date)
    if (date) byDate.set(date, row)
  }
  return [...byDate.values()]
}

async function fetchListedInstitutional(stockCode, options = {}) {
  // Wave 6.4b (2026-05-18): mirror twseMarginAdapter range-mode fan-out.
  // TWSE T86 (fetchInstitutionalInvestors backend) is single-day, so a
  // multi-day request becomes M HTTP calls (one per calendar day, ALL
  // stocks returned per call, filtered client-side).
  //
  // Wave 3: bounded `mapLimit(4)` fan-out. B8 R2 keeps all successful
  // dates and records individual failures instead of discarding the range.
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate)
    const dayResults = await mapLimitSettled(days, RANGE_FAN_OUT_CONCURRENCY, (day) =>
      fetchInstitutionalInvestorsDeduped(day, options)
    )
    const errors = collectRangeErrors(days, dayResults)
    /** @type {Array<Record<string, unknown>>} */
    const accumulated = []
    for (const result of dayResults) {
      if (result?.status !== 'fulfilled') continue
      accumulated.push(
        ...result.value
          .filter((row) => normalizeStockCode(row.code) === stockCode)
          .map(normalizeTwseInstitutionalRow)
          .filter(Boolean)
      )
    }
    // Codex R1 P1.2 defense: even with the TPEx date-format fix, defend
    // against any future contract drift by re-filtering accumulated rows
    // through the requested range. A row dated outside [startDate, endDate]
    // (e.g., the endpoint silently returning latest-day) is dropped here.
    const filtered = accumulated.filter((row) =>
      isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
    )
    return withOfficialProvenance(sortByDateDesc(dedupeInstitutionalRowsByDate(filtered)), 'twse', {
      freshness: errors.length > 0 ? 'fallback' : 'live',
      fallbackReason: errors.length > 0 ? 'twse-partial' : null,
      isPartial: errors.length > 0,
      errors,
    })
  }

  const queryDate = resolveQueryDate(options)
  const rows = await fetchInstitutionalInvestorsDeduped(queryDate, options)
  const data = rows
    .filter((row) => normalizeStockCode(row.code) === stockCode)
    .map(normalizeTwseInstitutionalRow)
    .filter(Boolean)
    .filter((row) => isWithinRequestedRange(row.date, options))

  return withOfficialProvenance(sortByDateDesc(data), 'twse')
}

async function fetchOtcInstitutionalSingleDay(stockCode, queryDate, options = {}) {
  // Wave 2 (Codex Round 12 LGTM v4): route through the all-stock
  // singleflight + short-TTL cache. Two OTC holdings requesting the
  // same date now share one upstream TPEx call; each filters the
  // returned all-stock payload by its own stockCode.
  const { rows, payloadDate } = await fetchTpexInstiDailyAllStock(queryDate, options)
  return rows
    .filter((row) => normalizeStockCode(row?.[0]) === stockCode)
    .map((row) => normalizeTpexInstitutionalRow(row, payloadDate))
    .filter(Boolean)
}

async function fetchOtcInstitutional(stockCode, options = {}) {
  // Wave 6.4b (2026-05-18): mirror twseMarginAdapter.fetchOtcMargin range-mode
  // fan-out. TPEx insti/dailyTrade is single-day per call.
  //
  // Wave 3: bounded `mapLimit(4)` mirror of fetchListedInstitutional.
  // Uses the all-stock singleflight
  // (via fetchOtcInstitutionalSingleDay) so multiple OTC holdings on
  // the same date share one upstream TPEx call.
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate)
    const dayResults = await mapLimitSettled(days, RANGE_FAN_OUT_CONCURRENCY, (day) =>
      fetchOtcInstitutionalSingleDay(stockCode, day, options)
    )
    const errors = collectRangeErrors(days, dayResults)
    /** @type {Array<Record<string, unknown>>} */
    const accumulated = []
    for (const result of dayResults) {
      if (result?.status !== 'fulfilled') continue
      accumulated.push(...result.value)
    }
    // R1 P1.2 defense: re-filter (see fetchListedInstitutional comment).
    const filtered = accumulated.filter((row) =>
      isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
    )
    return withOfficialProvenance(sortByDateDesc(dedupeInstitutionalRowsByDate(filtered)), 'tpex', {
      freshness: errors.length > 0 ? 'fallback' : 'live',
      fallbackReason: errors.length > 0 ? 'tpex-partial' : null,
      isPartial: errors.length > 0,
      errors,
    })
  }

  const queryDate = resolveQueryDate(options)
  const rows = await fetchOtcInstitutionalSingleDay(stockCode, queryDate, options)
  const data = rows.filter((row) => isWithinRequestedRange(row.date, options))
  return withOfficialProvenance(sortByDateDesc(data), 'tpex')
}

export async function fetchInstitutionalFromOfficial(stockCode, options = {}) {
  const code = normalizeStockCode(stockCode)
  if (!isCommonStockCode(code)) {
    return withOfficialProvenance([], 'fallback', {
      freshness: 'fallback',
      fallbackReason: 'parse-failed',
    })
  }

  const market = normalizeMarket(options?.market)
  if (market === 'listed') return fetchListedInstitutional(code, options)
  if (market === 'otc') return fetchOtcInstitutional(code, options)

  let listedError = null
  const listedRows = await fetchListedInstitutional(code, options).catch((error) => {
    listedError = error
    return []
  })
  if (listedRows.length > 0) return listedRows

  // Range-mode adapters preserve exact per-day failures on partial arrays.
  // If every listed day failed, keep that metadata through the auto-market
  // merge instead of replacing it with an uninformative OTC clean-empty.
  const listedDegraded =
    listedRows.length === 0 &&
    (listedRows.provenance?.source === 'fallback' ||
      listedRows.provenance?.freshness === 'fallback' ||
      listedRows.isPartial === true ||
      listedRows.errors?.length > 0)

  // PR #167 R2 P2 (Codex 2026-05-19): if listed succeeded clean-empty and
  // OTC throws, return the listed empty-success array instead of propagating
  // the OTC error. The auto-market semantic is "try listed, fall back to
  // OTC"; a listed empty-success is a valid result that shouldn't be erased
  // by a downstream OTC failure.
  const otcRows = await fetchOtcInstitutional(code, options).catch((error) => {
    if (listedError) throw listedError
    // R3 nuance: if listed was degraded (range-fail), the OTC throw is the
    // second failure. Re-throw OTC so source-result captures it.
    if (listedDegraded) throw error
    return listedRows
  })
  if (otcRows.length > 0) return otcRows
  if (listedError) throw listedError

  // PR #167 R3 P1: both attempts produced empty arrays. Surface the more
  // informative provenance:
  // - listed degraded (TWSE failed in range mode) → return listedRows so
  //   the failure attribution survives to the helper
  // - otherwise → return otcRows (preserves OTC's clean empty-success or
  //   degraded TPEx provenance per R2 P1)
  if (listedDegraded) return listedRows
  return otcRows
}

export async function fetchInstitutionalFromOfficialSourceResult(stockCode, options = {}) {
  try {
    const rows = await fetchInstitutionalFromOfficial(stockCode, options)
    return createSourceResult(rows, rows.provenance || { source: 'fallback' })
  } catch (error) {
    const market = normalizeMarket(options?.market)
    return createSourceResult(null, {
      source: market === 'listed' ? 'twse' : market === 'otc' ? 'tpex' : 'fallback',
      fetchedAt: new Date().toISOString(),
      freshness: 'fallback',
      preliminary: false,
      fallbackReason: normalizeFallbackReason(error) || 'http-5xx',
    })
  }
}

export async function fetchInstitutionalWithFallback(stockCode, options = {}) {
  const result = await fetchInstitutionalFromOfficialSourceResult(stockCode, options)
  if (Array.isArray(result.data) && result.data.length > 0) return result.data

  const fallbackRows = await fetchFinMindFallbackRows(
    stockCode,
    options,
    result.provenance?.source || 'official'
  )
  if (fallbackRows) return fallbackRows

  return withOfficialProvenance([], 'finmind', {
    fallbackReason: officialFallbackReason(result.provenance?.source || 'official'),
  })
}

function getQueryCode(query) {
  return typeof query === 'string' ? query : query?.stockCode || query?.code
}

function canFetchOfficialInstitutional(query) {
  return isCommonStockCode(getQueryCode(query))
}

export const twseInstitutionalSourceAdapter = createStockDataSource({
  name: 'twse:institutional',
  source: 'twse',
  canSatisfy: canFetchOfficialInstitutional,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchInstitutionalFromOfficial(code, { ...options, market: 'listed' })
  },
})

export const tpexInstitutionalSourceAdapter = createStockDataSource({
  name: 'tpex:institutional',
  source: 'tpex',
  canSatisfy: canFetchOfficialInstitutional,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchInstitutionalFromOfficial(code, { ...options, market: 'otc' })
  },
})
