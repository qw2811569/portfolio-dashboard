// @ts-check

import { queryFinMindDataset } from '../finmind-governor.js'
import {
  fetchInstitutionalInvestorsDeduped,
  fetchListedStocksCatalog,
} from '../twse-market-data.js'
import {
  normalizeIndustryCode,
  resolveIndustryExclusion,
  resolveSectorName,
} from './twse-industry-map.js'

export const SECTOR_FLOW_TOP_PER_SIDE = 4
export const SECTOR_FLOW_TOP_STOCKS = 3
export const CONCENTRATION_HIGH_THRESHOLD = 0.7
export const MISSING_STOCKS_PARTIAL_THRESHOLD = 0.05
// A sector whose NET flow is below this (億元) is not a headline "資金流入/流出"
// — it is noise (often heavy bull/bear cancellation). Keep it out of the top-N
// rows so a ~0 net sector can't surface as a "top inflow" (Qwen W2-A #2).
export const MIN_SECTOR_NET_AMT = 1

export const SECTOR_FLOW_SCOPE = Object.freeze({
  market: 'TWSE_listed_only',
  exclusions: Object.freeze(['otc_tpex', 'emerging', 'warrants', 'etfs', 'tdr_91', 'preferred']),
  catalogSource: 'twse:t187ap03_L',
})

/**
 * @typedef {{
 *   code: string,
 *   name?: string,
 *   shortName?: string,
 *   industryCode?: string | null,
 * }} ListedCatalogRow
 */

/**
 * @typedef {{
 *   code: string,
 *   name: string,
 *   industryCode: string,
 *   amt: number,
 * }} StockContribution
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanText(value) {
  return String(value ?? '').trim()
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function finiteNumber(value) {
  if (value == null || value === '') return null
  const n = Number(String(value).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeStockCode(value) {
  return cleanText(value).toUpperCase()
}

/**
 * @param {number} value
 * @returns {number}
 */
function roundAmount(value) {
  if (!Number.isFinite(value)) return 0
  return Math.round((value + Number.EPSILON) * 100) / 100
}

/**
 * @param {number} value
 * @returns {number}
 */
function roundPct(value) {
  if (!Number.isFinite(value)) return 0
  return Math.round((value + Number.EPSILON) * 10) / 10
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function toIsoString(value) {
  const resolved = value instanceof Date ? value : new Date(value || Date.now())
  return Number.isFinite(resolved.getTime()) ? resolved.toISOString() : new Date().toISOString()
}

/**
 * @param {unknown} dates
 * @returns {string[]}
 */
function normalizeTargetDates(dates) {
  if (!Array.isArray(dates)) return []
  return [...new Set(dates.map(cleanText).filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

/**
 * @param {string} code
 * @returns {'preferred' | 'etfs' | 'warrants' | null}
 */
function resolveCodeExclusion(code) {
  if (/[A-Z]/i.test(code)) return 'preferred'
  if (/^00/.test(code)) return 'etfs'
  if (!/^\d{4}$/.test(code)) return 'warrants'
  return null
}

/**
 * @param {ListedCatalogRow | undefined} row
 * @returns {'tdr_91' | 'preferred' | 'etfs' | 'warrants' | null}
 */
function resolveCatalogExclusion(row) {
  if (!row) return null
  return (
    resolveIndustryExclusion(row.industryCode) || resolveCodeExclusion(normalizeStockCode(row.code))
  )
}

/**
 * @param {Record<string, number>} counts
 * @param {string | null} reason
 */
function incrementReason(counts, reason) {
  if (!reason) return
  counts[reason] = (counts[reason] || 0) + 1
}

/**
 * @param {unknown} input
 * @returns {Map<string, ListedCatalogRow>}
 */
function coerceListedByCode(input) {
  if (input instanceof Map) return input
  const map = new Map()
  if (Array.isArray(input)) {
    for (const row of input) {
      const code = normalizeStockCode(row?.code)
      if (code) map.set(code, { ...row, code })
    }
    return map
  }
  if (input && typeof input === 'object') {
    for (const [code, row] of Object.entries(input)) {
      const normalized = normalizeStockCode(code)
      if (!normalized) continue
      map.set(normalized, { ...(row && typeof row === 'object' ? row : {}), code: normalized })
    }
  }
  return map
}

/**
 * @param {unknown} listedCatalog
 */
function buildListedCatalogIndex(listedCatalog) {
  /** @type {Map<string, ListedCatalogRow>} */
  const listedByCode = new Map()
  /** @type {Set<string>} */
  const eligibleCodes = new Set()
  /** @type {Record<string, number>} */
  const excludedCounts = {}
  const rows = Array.isArray(listedCatalog) ? listedCatalog : []

  for (const row of rows) {
    const code = normalizeStockCode(row?.code)
    if (!code) continue
    const normalizedRow = {
      code,
      name: cleanText(row?.name),
      shortName: cleanText(row?.shortName),
      industryCode: normalizeIndustryCode(row?.industryCode),
    }
    const exclusion = resolveCatalogExclusion(normalizedRow)
    if (exclusion) {
      incrementReason(excludedCounts, exclusion)
      continue
    }
    listedByCode.set(code, normalizedRow)
    eligibleCodes.add(code)
  }

  return {
    listedByCode,
    eligibleCodes,
    totalCatalogCount: rows.length,
    eligibleCatalogCount: eligibleCodes.size,
    excludedCounts,
  }
}

/**
 * @param {string} date
 * @param {{
 *   listedByCode: Map<string, ListedCatalogRow> | Record<string, ListedCatalogRow> | ListedCatalogRow[],
 *   query?: typeof queryFinMindDataset,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<Map<string, number>>}
 */
export async function fetchFinMindListedClosesForDate(date, options) {
  const listedByCode = coerceListedByCode(options?.listedByCode)
  const query = options?.query || queryFinMindDataset
  const raw = await query('price', {
    startDate: date,
    endDate: date,
    ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  })
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
  /** @type {Map<string, number>} */
  const closes = new Map()

  for (const row of rows) {
    const code = normalizeStockCode(row?.stock_id ?? row?.stockId ?? row?.code ?? row?.Code)
    if (!code) continue
    const catalogRow = listedByCode.get(code)
    if (!catalogRow || resolveCatalogExclusion(catalogRow)) continue
    if (resolveCodeExclusion(code)) continue
    const close = finiteNumber(row?.close ?? row?.Close ?? row?.closing_price)
    if (close == null) continue
    closes.set(code, close)
  }

  return closes
}

/**
 * @param {unknown} value
 * @returns {Map<string, number>}
 */
function coerceCloseMap(value) {
  if (value instanceof Map) return value
  const map = new Map()
  const rows = Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : []
  for (const row of rows) {
    const code = normalizeStockCode(row?.code ?? row?.stock_id ?? row?.stockId ?? row?.Code)
    const close = finiteNumber(row?.close ?? row?.Close ?? row?.closing_price)
    if (code && close != null) map.set(code, close)
  }
  return map
}

/**
 * @param {unknown} value
 * @returns {Array<Record<string, unknown>>}
 */
function coerceRows(value) {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.data)) return value.data
  return []
}

/**
 * Parse a fetched TWSE T86 table into eligible net-share rows plus malformed
 * codes (present in the table with an unusable net value). Omitted codes are
 * absent from both sets so the caller can distinguish them from bad rows.
 *
 * @param {unknown} rows
 * @param {Map<string, ListedCatalogRow>} listedByCode
 * @returns {{ netByCode: Map<string, number>, malformedCodes: Set<string> }}
 */
function buildT86NetByCode(rows, listedByCode) {
  const netByCode = new Map()
  const malformedCodes = new Set()
  for (const row of coerceRows(rows)) {
    const code = normalizeStockCode(row?.code ?? row?.stock_id ?? row?.Code ?? row?.['證券代號'])
    if (!code) continue
    const catalogRow = listedByCode.get(code)
    if (!catalogRow || resolveCatalogExclusion(catalogRow)) continue
    if (resolveCodeExclusion(code)) continue
    const netShares = finiteNumber(
      row?.totalNet ??
        row?.total_net ??
        row?.netShares ??
        row?.net_shares ??
        row?.['三大法人買賣超股數']
    )
    if (netShares == null) {
      malformedCodes.add(code)
      continue
    }
    netByCode.set(code, netShares)
  }
  return { netByCode, malformedCodes }
}

/**
 * @param {unknown} code
 * @returns {{ sectorCode: string, sector: string, unknownCode?: true }}
 */
function sectorDescriptor(code) {
  const sectorCode = normalizeIndustryCode(code)
  const resolved = resolveSectorName(sectorCode)
  if (typeof resolved === 'string') return { sectorCode, sector: resolved }
  return resolved
}

/**
 * @param {Map<string, StockContribution>} stockTotals
 */
function buildSectorRows(stockTotals) {
  /** @type {Map<string, { sectorCode: string, sector: string, unknownCode?: true, amt: number, stocks: StockContribution[] }>} */
  const sectors = new Map()

  for (const stock of stockTotals.values()) {
    if (!Number.isFinite(stock.amt) || stock.amt === 0) continue
    const descriptor = sectorDescriptor(stock.industryCode)
    const current = sectors.get(descriptor.sectorCode) || {
      sectorCode: descriptor.sectorCode,
      sector: descriptor.sector,
      unknownCode: descriptor.unknownCode,
      amt: 0,
      stocks: [],
    }
    current.amt += stock.amt
    current.stocks.push(stock)
    sectors.set(descriptor.sectorCode, current)
  }

  return [...sectors.values()].map((sector) => {
    const direction = sector.amt >= 0 ? 1 : -1
    // Top contributors are the SAME-DIRECTION movers — the stocks actually
    // driving the sector's net flow. Opposite-direction stocks net into
    // othersAmt. pct + concentration use the GROSS same-direction sum as the
    // denominator (not |net sector|), so pct can never exceed 100% and
    // concentration stays bounded [0,1] even when the net is tiny from heavy
    // bull/bear cancellation (Qwen W2-A #1/#2).
    const sameDir = sector.stocks.filter((stock) => (direction > 0 ? stock.amt > 0 : stock.amt < 0))
    const grossSameDir = sameDir.reduce((sum, stock) => sum + Math.abs(stock.amt), 0)
    const sortedStocks = [...sameDir].sort((a, b) => Math.abs(b.amt) - Math.abs(a.amt))
    const topRaw = sortedStocks.slice(0, SECTOR_FLOW_TOP_STOCKS)
    const topRawSum = topRaw.reduce((sum, stock) => sum + stock.amt, 0)
    const pct = (amt) => (grossSameDir > 0 ? roundPct((Math.abs(amt) / grossSameDir) * 100) : 0)
    const topOneRatio =
      topRaw.length > 0 && grossSameDir > 0 ? Math.abs(topRaw[0].amt) / grossSameDir : 0

    const row = {
      sectorCode: sector.sectorCode,
      sector: sector.sector,
      amt: roundAmount(sector.amt),
      stockCount: sector.stocks.length,
      top: topRaw.map((stock) => ({
        code: stock.code,
        name: stock.name,
        amt: roundAmount(stock.amt),
        pct: pct(stock.amt),
      })),
      // Net of everything after the same-direction top-3: remaining same-dir flow
      // PLUS all opposite-direction flow. A negative othersAmt in an inflow sector
      // honestly says "the rest net to an outflow" rather than hiding it.
      othersAmt: roundAmount(sector.amt - topRawSum),
      concentrationRisk: topOneRatio > CONCENTRATION_HIGH_THRESHOLD ? 'high' : 'normal',
    }
    if (sector.unknownCode) row.unknownCode = true
    return row
  })
}

/**
 * @param {{
 *   targetDates?: string[],
 *   listedCatalog?: ListedCatalogRow[],
 *   fetchCloses?: (date: string, options: { listedByCode: Map<string, ListedCatalogRow> }) => Promise<Map<string, number> | unknown>,
 *   fetchT86?: (date: string) => Promise<unknown>,
 *   now?: (() => Date | string | number) | Date | string | number,
 * }} options
 */
export async function computeSectorFlow(options = {}) {
  const targetDates = normalizeTargetDates(options.targetDates)
  const catalogIndex = buildListedCatalogIndex(options.listedCatalog)
  const fetchCloses =
    options.fetchCloses ||
    ((date, { listedByCode }) => fetchFinMindListedClosesForDate(date, { listedByCode }))
  const fetchT86 = options.fetchT86 || fetchInstitutionalInvestorsDeduped
  const nowValue = typeof options.now === 'function' ? options.now() : options.now || new Date()

  /** @type {Map<string, StockContribution>} */
  const stockTotals = new Map()
  /** @type {string[]} */
  const actualDates = []
  /** @type {Array<{ date: string, reason: string }>} */
  const droppedDates = []
  /** @type {Set<string>} */
  const missingStockCodes = new Set()
  /** @type {Array<{ date: string, joinedCodeCount: number, missingCodeCount: number }>} */
  const dateCoverage = []

  for (const date of targetDates) {
    let closes
    try {
      closes = coerceCloseMap(await fetchCloses(date, { listedByCode: catalogIndex.listedByCode }))
    } catch (error) {
      droppedDates.push({ date, reason: classifyDateDropReason(error, 'close_fetch_failed') })
      continue
    }
    if (closes.size === 0) {
      droppedDates.push({ date, reason: 'missing_close' })
      continue
    }

    let t86Rows
    try {
      t86Rows = await fetchT86(date)
    } catch (error) {
      droppedDates.push({ date, reason: classifyDateDropReason(error, 't86_fetch_failed') })
      continue
    }
    const { netByCode: t86ByCode, malformedCodes: malformedT86Codes } = buildT86NetByCode(
      t86Rows,
      catalogIndex.listedByCode
    )
    if (t86ByCode.size === 0) {
      droppedDates.push({ date, reason: 'missing_t86' })
      continue
    }

    let joinedCodeCount = 0
    let missingCodeCount = 0
    for (const code of catalogIndex.eligibleCodes) {
      const close = closes.get(code)
      // When the full T86 table was fetched (t86ByCode.size > 0), a listed stock
      // with a valid close that is omitted from T86 had zero institutional trading
      // that day — treat it as 0. Missing close or malformed T86 rows remain missing.
      if (close == null || malformedT86Codes.has(code)) {
        missingStockCodes.add(code)
        missingCodeCount += 1
        continue
      }
      const netShares = t86ByCode.has(code) ? t86ByCode.get(code) : 0
      const notional = (netShares * close) / 100_000_000
      if (!Number.isFinite(notional)) {
        missingStockCodes.add(code)
        missingCodeCount += 1
        continue
      }
      if (notional !== 0) {
        const catalogRow = catalogIndex.listedByCode.get(code)
        const existing = stockTotals.get(code) || {
          code,
          name: catalogRow?.shortName || catalogRow?.name || code,
          industryCode: catalogRow?.industryCode || '',
          amt: 0,
        }
        existing.amt += notional
        stockTotals.set(code, existing)
      }
      joinedCodeCount += 1
    }

    if (joinedCodeCount === 0) {
      droppedDates.push({ date, reason: 'no_joined_rows' })
      continue
    }
    actualDates.push(date)
    dateCoverage.push({ date, joinedCodeCount, missingCodeCount })
  }

  const allSectorRows = buildSectorRows(stockTotals)
  const sectorIndex = Object.fromEntries(
    allSectorRows.map((row) => [row.sectorCode, roundAmount(row.amt)])
  )
  const inflowRows = allSectorRows
    .filter((row) => row.amt >= MIN_SECTOR_NET_AMT)
    .sort((a, b) => b.amt - a.amt)
    .slice(0, SECTOR_FLOW_TOP_PER_SIDE)
  const outflowRows = allSectorRows
    .filter((row) => row.amt <= -MIN_SECTOR_NET_AMT)
    .sort((a, b) => a.amt - b.amt)
    .slice(0, SECTOR_FLOW_TOP_PER_SIDE)

  const missingRatio =
    catalogIndex.eligibleCatalogCount > 0
      ? missingStockCodes.size / catalogIndex.eligibleCatalogCount
      : 0
  const coverageMode = resolveCoverageMode({
    targetDateCount: targetDates.length,
    actualDateCount: actualDates.length,
    droppedDateCount: droppedDates.length,
    missingRatio,
  })

  return {
    version: 1,
    asOf: toIsoString(nowValue),
    window: {
      start: targetDates[0] || null,
      end: targetDates[targetDates.length - 1] || null,
      dates: targetDates,
      expected: targetDates.length,
      actual: actualDates.length,
    },
    scope: {
      market: SECTOR_FLOW_SCOPE.market,
      exclusions: [...SECTOR_FLOW_SCOPE.exclusions],
      catalogSource: SECTOR_FLOW_SCOPE.catalogSource,
    },
    sectorIndex,
    rows: [...inflowRows, ...outflowRows],
    provenance: {
      sources: {
        catalog: 'twse:t187ap03_L',
        close: 'finmind:TaiwanStockPrice',
        institutional: 'twse:T86',
      },
      contributingDates: {
        expected: targetDates,
        actual: actualDates,
        dropped: droppedDates,
      },
      coverage: {
        mode: coverageMode,
        catalogCount: catalogIndex.totalCatalogCount,
        eligibleCatalogCount: catalogIndex.eligibleCatalogCount,
        droppedCodeCount: missingStockCodes.size,
        droppedCodeRatio: roundPct(missingRatio * 100),
        excludedCatalogCounts: catalogIndex.excludedCounts,
        byDate: dateCoverage,
      },
    },
  }
}

/**
 * @param {{
 *   targetDateCount: number,
 *   actualDateCount: number,
 *   droppedDateCount: number,
 *   missingRatio: number,
 * }} input
 * @returns {'empty' | 'full' | 'partial' | 'partial_missing_stocks' | 'no_contributing_dates'}
 */
function resolveCoverageMode(input) {
  if (input.targetDateCount === 0) return 'empty'
  if (input.actualDateCount === 0) return 'no_contributing_dates'
  if (input.missingRatio > MISSING_STOCKS_PARTIAL_THRESHOLD) return 'partial_missing_stocks'
  if (input.droppedDateCount > 0 || input.missingRatio > 0) return 'partial'
  return 'full'
}

/**
 * @param {unknown} error
 * @param {string} fallback
 * @returns {string}
 */
function classifyDateDropReason(error, fallback) {
  const code = cleanText(error?.code)
  if (code) return code
  const status = finiteNumber(error?.status)
  if (status === 429 || status === 402) return 'rate_limited'
  const text = `${cleanText(error?.name)} ${cleanText(error?.message)}`
  if (/abort|timeout|timed out/i.test(text)) return 'timeout'
  return fallback
}

/**
 * Convenience orchestration for W2-B. W2-A tests should prefer computeSectorFlow
 * with fixtures; production callers can inject every dependency here.
 *
 * @param {{
 *   targetDates?: string[],
 *   listedCatalog?: ListedCatalogRow[],
 *   fetchCatalog?: () => Promise<ListedCatalogRow[]>,
 *   fetchCloses?: (date: string, options: { listedByCode: Map<string, ListedCatalogRow> }) => Promise<Map<string, number> | unknown>,
 *   fetchT86?: (date: string) => Promise<unknown>,
 *   now?: (() => Date | string | number) | Date | string | number,
 * }} options
 */
export async function buildSectorFlow(options = {}) {
  const listedCatalog =
    options.listedCatalog || (await (options.fetchCatalog || fetchListedStocksCatalog)())
  return computeSectorFlow({ ...options, listedCatalog })
}
