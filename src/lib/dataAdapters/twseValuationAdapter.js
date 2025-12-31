// @ts-check
import { fetchValuationMetrics } from '../../../api/_lib/twse-market-data.js'
import {
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
} from './sourceAdapter.js'
import {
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

function normalizeMarket(value = '') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function normalizeTwseValuationRow(row = {}) {
  const date = normalizeOfficialDate(row.date)
  const code = normalizeStockCode(row.code)
  if (!date || !code) return null

  return {
    date,
    asOf: normalizeOfficialDate(row.asOf) || date,
    isFallback: row.isFallback === true,
    code,
    stock_id: code,
    stockName: row.name || row.shortName || null,
    per: parseNullableNumber(row.peRatio),
    pbr: parseNullableNumber(row.priceBookRatio),
    dividendYield: parseNullableNumber(row.dividendYield),
  }
}

function normalizeTpexValuationRow(row = [], date = '') {
  const normalizedDate = normalizeOfficialDate(date)
  const code = normalizeStockCode(row?.[0])
  if (!normalizedDate || !code) return null

  return {
    date: normalizedDate,
    asOf: normalizedDate,
    isFallback: false,
    code,
    stock_id: code,
    stockName: String(row[1] || '').trim() || null,
    per: parseNullableNumber(row[2]),
    pbr: parseNullableNumber(row[6]),
    dividendYield: parseNullableNumber(row[5]),
  }
}

async function fetchListedValuation(stockCode, options = {}) {
  const queryDate = resolveQueryDate(options)
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  const isPinnedSingleDay = Boolean(startDate && endDate && startDate === endDate)
  const rows = await fetchValuationMetrics(queryDate, options)
  const data = rows
    .filter((row) => normalizeStockCode(row.code) === stockCode)
    .map(normalizeTwseValuationRow)
    .filter(Boolean)
    .filter(
      (row) =>
        (isPinnedSingleDay && row.isFallback === true && row.asOf === row.date) ||
        isWithinRequestedRange(row.date, options)
    )

  return withOfficialProvenance(sortByDateDesc(data), 'twse')
}

async function fetchOtcValuation(stockCode, options = {}) {
  const queryDate = resolveQueryDate(options)
  const payload = await postTpexJson(
    'afterTrading/peQryDate',
    {
      date: queryDate.replace(/-/g, ''),
      cate: '',
    },
    options
  )
  const table = Array.isArray(payload?.tables) ? payload.tables[0] : null
  const rows = Array.isArray(table?.data) ? table.data : []
  const payloadDate = normalizeOfficialDate(table?.date || payload?.date) || queryDate
  const data = rows
    .filter((row) => normalizeStockCode(row?.[0]) === stockCode)
    .map((row) => normalizeTpexValuationRow(row, payloadDate))
    .filter(Boolean)
    .filter((row) => isWithinRequestedRange(row.date, options))

  return withOfficialProvenance(sortByDateDesc(data), 'tpex')
}

export async function fetchValuationFromOfficial(stockCode, options = {}) {
  const code = normalizeStockCode(stockCode)
  if (!isCommonStockCode(code)) {
    return withOfficialProvenance([], 'fallback', {
      freshness: 'fallback',
      fallbackReason: 'parse-failed',
    })
  }

  const market = normalizeMarket(options?.market)
  if (market === 'listed') return fetchListedValuation(code, options)
  if (market === 'otc') return fetchOtcValuation(code, options)

  let listedError = null
  const listedRows = await fetchListedValuation(code, options).catch((error) => {
    listedError = error
    return []
  })
  if (listedRows.length > 0) return listedRows

  // PR #167 R3 P1 (Codex 2026-05-19): range-mode adapters return degraded
  // empty arrays (not throw) on hard errors. Detect for merge.
  const listedDegraded = listedRows.length === 0 && listedRows.provenance?.source === 'fallback'

  const otcRows = await fetchOtcValuation(code, options).catch((error) => {
    if (listedError) throw listedError
    if (listedDegraded) throw error
    return listedRows
  })
  if (otcRows.length > 0) return otcRows
  if (listedError) throw listedError

  if (listedDegraded) return listedRows
  return otcRows
}

export async function fetchValuationFromOfficialSourceResult(stockCode, options = {}) {
  try {
    const rows = await fetchValuationFromOfficial(stockCode, options)
    return createSourceResult(
      rows.length > 0 ? rows : null,
      rows.provenance || { source: 'fallback' }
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

export async function fetchValuationWithFallback(stockCode, options = {}) {
  const result = await fetchValuationFromOfficialSourceResult(stockCode, options)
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

function canFetchOfficialValuation(query) {
  return isCommonStockCode(getQueryCode(query))
}

export const twseValuationSourceAdapter = createStockDataSource({
  name: 'twse:valuation',
  source: 'twse',
  canSatisfy: canFetchOfficialValuation,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchValuationFromOfficial(code, { ...options, market: 'listed' })
  },
})

export const tpexValuationSourceAdapter = createStockDataSource({
  name: 'tpex:valuation',
  source: 'tpex',
  canSatisfy: canFetchOfficialValuation,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchValuationFromOfficial(code, { ...options, market: 'otc' })
  },
})
