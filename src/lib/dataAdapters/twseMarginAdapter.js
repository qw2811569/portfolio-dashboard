// @ts-check
import { captureChipsRawObservation, attachChipsRawObservation } from '../chipsCoreObservation.js'
import {
  fetchMarginTradingBalances,
  fetchMarginTradingBalancesDeduped,
} from '../../../api/_lib/twse-market-data.js'
import {
  attachAdapterResultMetadata,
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

const RANGE_FAN_OUT_CONCURRENCY = 4

// Only failure/unfinished probe history is persisted. Keep whole snapshots
// (including their original scope) and explicitly flag any omitted history.
export function limitMarginDiagnostics(records = [], previouslyTruncated = false) {
  const unique = new Map()
  for (const record of Array.isArray(records) ? records : []) {
    const coverage = record?.rangeCoverage
    if (
      !coverage ||
      !(
        record.errors?.length ||
        coverage.errors?.length ||
        coverage.failed?.length ||
        coverage.notAttempted?.length ||
        coverage.stopReason ||
        coverage.notAttemptedByCap
      )
    )
      continue
    unique.set(JSON.stringify(record), record)
  }
  const ordered = [...unique.values()].sort((a, b) =>
    String(b.fetchedAt || '').localeCompare(String(a.fetchedAt || ''))
  )
  const kept = []
  let bytes = 2 // JSON array brackets
  let truncated = previouslyTruncated === true
  const encoder = new TextEncoder()
  for (const record of ordered) {
    const size = encoder.encode(JSON.stringify(record)).byteLength + (kept.length ? 1 : 0)
    if (kept.length >= 8 || bytes + size > 16384) {
      truncated = true
      continue
    }
    kept.push(record)
    bytes += size
  }
  return {
    ...(kept.length ? { officialDiagnostics: kept } : {}),
    ...(truncated ? { officialDiagnosticsTruncated: true } : {}),
  }
}

function isHardOfficialError(err) {
  return Boolean(err)
}

async function mapLimitFailFast(items, limit, fn, state, isHardError) {
  const results = new Array(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, limit), items.length || 1)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (state.hardError) return
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      try {
        results[index] = { ok: true, value: await fn(items[index], index) }
      } catch (error) {
        results[index] = { ok: false, error }
        if (!state.hardError && isHardError(error)) {
          state.hardError = error
        }
      }
    }
  })
  await Promise.all(workers)
  return results
}

// Only TWSE range attribution: settled requests include legal empty days.
function marginRangeMetadata(days, results, stopped, startDate, endDate) {
  const requestedDayCount =
    Math.round(
      (new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) /
        86_400_000
    ) + 1
  const omittedDayCount = requestedDayCount - days.length
  const capEnd = days[0] ? new Date(`${days[0]}T00:00:00Z`) : null
  if (capEnd) capEnd.setUTCDate(capEnd.getUTCDate() - 1)
  const attempted = days.filter((_, index) => results[index])
  const succeeded = days.filter((_, index) => results[index]?.ok)
  const failed = days.filter((_, index) => results[index] && !results[index].ok)
  const errors = []
  for (let index = 0; index < days.length; index += 1) {
    const result = results[index]
    if (!result || result.ok) continue
    const error = result.error
    const reason =
      error?.reason === 'timeout' || ['TimeoutError', 'AbortError'].includes(error?.name)
        ? 'timeout'
        : normalizeFallbackReason(error)
    errors.push({
      date: days[index],
      reason: [
        'shape-mismatch',
        'parse-failed',
        'http-5xx',
        'timeout',
        'quota-exhausted',
        'invalid-provenance-shape',
      ].includes(reason)
        ? reason
        : 'twse-failed',
    })
  }
  return {
    errors,
    rangeCoverage: {
      source: 'twse',
      requestedDays: days,
      attempted,
      succeeded,
      absence: days.filter((_, index) => results[index]?.ok && results[index].value.length === 0),
      failed,
      notAttempted: days.filter((_, index) => !results[index]),
      stopReason: stopped ? 'failfast' : null,
      // The existing 92-day fan-out cap must not look like complete coverage.
      ...(omittedDayCount > 0
        ? {
            requestedRange: { startDate, endDate },
            requestedDayCount,
            notAttemptedByCap: {
              startDate,
              endDate: capEnd.toISOString().slice(0, 10),
              count: omittedDayCount,
              reason: 'fanout-cap',
            },
          }
        : {}),
    },
  }
}

function normalizeMarket(value = '') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function normalizeTwseMarginRow(row = {}) {
  const date = normalizeOfficialDate(row.date)
  const code = normalizeStockCode(row.code)
  if (!date || !code) return null

  // Raw TWSE MI_MARGN probe (2026-11-10, 12-23, 12-30, 12-31) showed 0
  // blank/'--' numeric cells and '0' for untraded sides; preserve null from parseTwseNumber.
  return attachChipsRawObservation(
    {
      date,
      code,
      stock_id: code,
      stockName: row.name || row.shortName || null,
      marginBuy: parseNullableNumber(row.marginBuy),
      marginSell: parseNullableNumber(row.marginSell),
      marginCashRepayment: parseNullableNumber(row.marginCashRepayment),
      // ROOT-A: balances are nullable (missing = unknown, not 0) to match the
      // FinMind margin contract — else the same stock shows different chip signals
      // depending on which adapter served it.
      marginBalance: parseNullableNumber(row.marginBalance),
      marginPrevBalance: parseNullableNumber(row.marginPrevBalance),
      marginLimit: parseNullableNumber(row.marginLimit),
      shortBuy: parseNullableNumber(row.shortBuy),
      shortSell: parseNullableNumber(row.shortSell),
      shortStockRepayment: parseNullableNumber(row.shortStockRepayment),
      shortBalance: parseNullableNumber(row.shortBalance),
      shortPrevBalance: parseNullableNumber(row.shortPrevBalance),
      shortLimit: parseNullableNumber(row.shortLimit),
      offset: parseNullableNumber(row.offset),
      note: String(row.note || '').trim() || null,
    },
    row.coreObservation
  )
}

function normalizeTpexMarginRow(row = [], date = '') {
  const normalizedDate = normalizeOfficialDate(date)
  const code = normalizeStockCode(row?.[0])
  if (!normalizedDate || !code) return null

  // Raw TPEx margin/balance probe (2026-11-10, 12-23, 12-30, 12-31) showed 0
  // blank/'--' numeric cells and '0' for untraded sides; blank/'--'/'—' stays null.
  return attachChipsRawObservation(
    {
      date: normalizedDate,
      code,
      stock_id: code,
      stockName: String(row[1] || '').trim() || null,
      marginPrevBalance: parseNullableNumber(row[2]),
      marginBuy: parseNullableNumber(row[3]),
      marginSell: parseNullableNumber(row[4]),
      marginCashRepayment: parseNullableNumber(row[5]),
      marginBalance: parseNullableNumber(row[6]),
      marginFinanceBalance: parseNullableNumber(row[7]),
      marginUsage: parseNullableNumber(row[8]),
      marginLimit: parseNullableNumber(row[9]),
      shortPrevBalance: parseNullableNumber(row[10]),
      shortSell: parseNullableNumber(row[11]),
      shortBuy: parseNullableNumber(row[12]),
      shortStockRepayment: parseNullableNumber(row[13]),
      shortBalance: parseNullableNumber(row[14]),
      shortFinanceBalance: parseNullableNumber(row[15]),
      shortUsage: parseNullableNumber(row[16]),
      shortLimit: parseNullableNumber(row[17]),
      offset: parseNullableNumber(row[18]),
      note: String(row[19] || '').trim() || null,
    },
    row.coreObservation
  )
}

async function fetchListedMargin(stockCode, options = {}) {
  // Wave 6.4a: when explicit startDate < endDate (range mode), fan-out
  // day-by-day per calendar day. TWSE MI_MARGN is single-day, so a real
  // multi-day view requires M HTTP calls (one per trading day, ALL stocks
  // returned per call, filtered client-side to the stock of interest).
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate)
    // Codex R1 P2: distinguish hard errors from valid empty days. Empty
    // result (holiday / no-data) is OK; HTTP 429/5xx/timeout is a fault
    // that must NOT be silently swallowed — degrade provenance to 'fallback'
    // so /api/finmind routes to FinMind instead of pretending TWSE succeeded.
    //
    // Codex Round 5 (2026-06-15): use the same bounded parallel fan-out as
    // institutional. The official daily limiter still caps process-wide TWSE
    // pressure at 4, but a cold 20-day margin range no longer waits one day
    // at a time.
    const failFastState = { hardError: null }
    const dayResults = await mapLimitFailFast(
      days,
      RANGE_FAN_OUT_CONCURRENCY,
      async (day) => {
        // Deduped: ~29 stocks over the same trailing dates share ONE all-stock
        // MI_MARGN fetch per date (singleflight + 60s TTL), instead of each stock
        // re-fetching it — the 2026-06-12 collect-chips 500 root cause (R34).
        return fetchMarginTradingBalancesDeduped(day, options)
      },
      failFastState,
      isHardOfficialError
    )
    const metadata = marginRangeMetadata(
      days,
      dayResults,
      Boolean(failFastState.hardError),
      startDate,
      endDate
    )
    if (failFastState.hardError) {
      return withOfficialProvenance([], 'fallback', {
        freshness: 'fallback',
        fallbackReason: 'twse-failed',
        ...metadata,
      })
    }
    /** @type {Array<Record<string, unknown>>} */
    const accumulated = []
    for (const result of dayResults) {
      if (!result || !result.ok) continue
      accumulated.push(
        ...result.value
          .filter((row) => normalizeStockCode(row.code) === stockCode)
          .map(normalizeTwseMarginRow)
          .filter(Boolean)
      )
    }
    // Codex PR #165 R1 P1.2 defense: re-filter accumulated rows through the
    // requested range so any contract drift (e.g. an endpoint silently
    // returning latest-day) can't poison the result.
    const filtered = accumulated.filter((row) =>
      isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
    )
    return withOfficialProvenance(sortByDateDesc(filtered), 'twse', metadata)
  }

  const queryDate = resolveQueryDate(options)
  const rows = await fetchMarginTradingBalancesDeduped(queryDate, options)
  const data = rows
    .filter((row) => normalizeStockCode(row.code) === stockCode)
    .map(normalizeTwseMarginRow)
    .filter(Boolean)
    .filter((row) => isWithinRequestedRange(row.date, options))

  return withOfficialProvenance(sortByDateDesc(data), 'twse')
}

async function fetchOtcMarginSingleDay(stockCode, queryDate, options = {}) {
  const payload = await postTpexJson(
    'margin/balance',
    { date: queryDate.replace(/-/g, '') },
    options
  )
  const table = Array.isArray(payload?.tables) ? payload.tables[0] : null
  let rows = Array.isArray(table?.data) ? table.data : []
  const rawDate = normalizeOfficialDate(table?.date || payload?.date)
  const payloadDate = rawDate || queryDate
  const valid =
    rawDate &&
    Array.isArray(table?.data) &&
    (!table?.date ||
      !payload?.date ||
      normalizeOfficialDate(table.date) === normalizeOfficialDate(payload.date)) &&
    rows.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 20 &&
        row.every((cell) => typeof cell === 'string' || Number.isFinite(cell))
    )
  const observation = valid ? captureChipsRawObservation('tpex', rawDate, 'tpex:margin') : null
  rows = rows.map((row) =>
    Array.isArray(row) ? attachChipsRawObservation([...row], observation) : row
  )
  return rows
    .filter((row) => normalizeStockCode(row?.[0]) === stockCode)
    .map((row) => normalizeTpexMarginRow(row, payloadDate))
    .filter(Boolean)
}

async function fetchOtcMargin(stockCode, options = {}) {
  // Codex R1 P1.2 (Wave 6.4a): mirror fetchListedMargin's range loop for
  // TPEx OTC. Previously OTC range queries returned only the end-date row
  // → partial-data regression for OTC stocks. TPEx margin/balance is also
  // single-day so same fan-out pattern applies.
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate)
    const failFastState = { hardError: null }
    const dayResults = await mapLimitFailFast(
      days,
      RANGE_FAN_OUT_CONCURRENCY,
      (day) => fetchOtcMarginSingleDay(stockCode, day, options),
      failFastState,
      isHardOfficialError
    )
    if (failFastState.hardError) {
      return withOfficialProvenance([], 'fallback', {
        freshness: 'fallback',
        fallbackReason: 'tpex-failed',
      })
    }
    /** @type {Array<Record<string, unknown>>} */
    const accumulated = []
    for (const result of dayResults) {
      if (!result || !result.ok) continue
      accumulated.push(...result.value)
    }
    // PR #165 R1 P1.2 defense: re-filter (see fetchListedMargin comment).
    const filtered = accumulated.filter((row) =>
      isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
    )
    return withOfficialProvenance(sortByDateDesc(filtered), 'tpex')
  }

  const queryDate = resolveQueryDate(options)
  const rows = await fetchOtcMarginSingleDay(stockCode, queryDate, options)
  const data = rows.filter((row) => isWithinRequestedRange(row.date, options))
  return withOfficialProvenance(sortByDateDesc(data), 'tpex')
}

export async function fetchMarginFromOfficial(stockCode, options = {}) {
  const code = normalizeStockCode(stockCode)
  if (!isCommonStockCode(code)) {
    return withOfficialProvenance([], 'fallback', {
      freshness: 'fallback',
      fallbackReason: 'parse-failed',
    })
  }

  const market = normalizeMarket(options?.market)
  if (market === 'listed') return fetchListedMargin(code, options)
  if (market === 'otc') return fetchOtcMargin(code, options)

  let listedError = null
  const listedRows = await fetchListedMargin(code, options).catch((error) => {
    listedError = error
    return []
  })
  if (listedRows.length > 0) return listedRows

  // PR #167 R3 P1 (Codex 2026-05-19): range-mode adapters return degraded
  // empty arrays (not throw) on hard errors. Detect it as a merge signal.
  const listedDegraded = listedRows.length === 0 && listedRows.provenance?.source === 'fallback'

  const otcRows = await fetchOtcMargin(code, options).catch((error) => {
    if (listedError) throw listedError
    if (listedDegraded) throw error
    return listedRows
  })
  if (otcRows.length > 0) {
    return listedRows.rangeCoverage
      ? attachAdapterResultMetadata(otcRows, {
          source: otcRows.provenance?.source,
          isPartial: otcRows.isPartial,
          errors: otcRows.errors,
          // A failed TWSE probe is attribution, not a gap in successful TPEx rows.
          rangeCoverage: { ...listedRows.rangeCoverage, errors: listedRows.errors },
        })
      : otcRows
  }
  if (listedError) throw listedError

  // R3 P1: surface failure attribution when listed is degraded.
  if (listedDegraded) return listedRows
  return listedRows.rangeCoverage
    ? attachAdapterResultMetadata(otcRows, {
        source: otcRows.provenance?.source,
        // An empty degraded TPEx result previously acquired fallbackErrors in
        // createSourceResult. Do not override that contract with explicit [].
        errors: createSourceResult(null, otcRows.provenance).errors,
        rangeCoverage: { ...listedRows.rangeCoverage, errors: listedRows.errors },
      })
    : otcRows
}

export async function fetchMarginFromOfficialSourceResult(stockCode, options = {}) {
  try {
    const rows = await fetchMarginFromOfficial(stockCode, options)
    return createSourceResult(
      rows.length > 0 ? rows : null,
      rows.provenance || { source: 'fallback' },
      rows.rangeCoverage ? { errors: rows.errors, rangeCoverage: rows.rangeCoverage } : {}
    )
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

export async function fetchMarginWithFallback(stockCode, options = {}) {
  const result = await fetchMarginFromOfficialSourceResult(stockCode, options)
  if (Array.isArray(result.data) && result.data.length > 0) return result.data

  const fallbackRows = await fetchFinMindFallbackRows(
    stockCode,
    options,
    result.provenance?.source || 'official'
  )
  if (fallbackRows) {
    return result.rangeCoverage
      ? withOfficialProvenance(fallbackRows, 'finmind', {
          ...fallbackRows.provenance,
          freshness: result.errors.length ? 'fallback' : fallbackRows.provenance?.freshness,
          fallbackReason: result.provenance.fallbackReason,
          errors: result.errors,
          rangeCoverage: result.rangeCoverage,
        })
      : fallbackRows
  }

  return withOfficialProvenance([], 'finmind', {
    fallbackReason: officialFallbackReason(result.provenance?.source || 'official'),
    ...(result.rangeCoverage
      ? {
          errors: result.errors,
          rangeCoverage: result.rangeCoverage,
          freshness: result.errors.length ? 'fallback' : 'live',
          fallbackReason: result.provenance.fallbackReason,
        }
      : {}),
  })
}

function getQueryCode(query) {
  return typeof query === 'string' ? query : query?.stockCode || query?.code
}

function canFetchOfficialMargin(query) {
  return isCommonStockCode(getQueryCode(query))
}

export const twseMarginSourceAdapter = createStockDataSource({
  name: 'twse:margin',
  source: 'twse',
  canSatisfy: canFetchOfficialMargin,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchMarginFromOfficial(code, { ...options, market: 'listed' })
  },
})

export const tpexMarginSourceAdapter = createStockDataSource({
  name: 'tpex:margin',
  source: 'tpex',
  canSatisfy: canFetchOfficialMargin,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchMarginFromOfficial(code, { ...options, market: 'otc' })
  },
})
