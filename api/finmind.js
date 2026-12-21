import { withApiAuth } from './_lib/auth-middleware.js'
import {
  carryFinMindEmptyEvidence,
  isFinMindRateLimitError,
  queryFinMindDataset,
  readFinMindEmptyEvidence,
} from './_lib/finmind-governor.js'
import { isFinMindContractError } from './_lib/finmind-errors.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from './_lib/finmind-maintenance.js'
// Institutional/margin row transforms live in a shared module so the chips
// correctness cron reconciles against the EXACT same bucketing as this route.
import {
  transformInstitutionalRows as transformInstitutional,
  transformMarginRows as transformMarginTrading,
} from './_lib/chips/finmind-cross-source.js'
import { recordSilentDrop } from './_lib/silentDropLog.js'
import { resolveStorageDataDir } from './_lib/local-data-root.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
// Vercel Serverless Function — FinMind 台股資料 API
// 來源：https://finmindtrade.com
// 免費使用，不需 API key（有 token 可提升 rate limit）
// Rate limit：無 token 300/hr，有 token 600/hr
//
// 支援的 dataset：
//   price           — 個股 / ETF 日線 close
//   adjustedPrice   — 個股 / ETF 還原日線 close（後復權）
//   institutional   — 三大法人買賣超
//   margin          — 融資融券
//   valuation       — PER/PBR/殖利率
//   financials      — 綜合損益表
//   balanceSheet    — 資產負債表
//   cashFlow        — 現金流量表
//   dividend        — 股利政策
//   dividendResult  — 除權息實際結果
//   capitalReductionReferencePrice — 減資恢復買賣參考價格
//   revenue         — 月營收（含歷史）
//   shareholding    — 外資持股比率
//   news            — 個股新聞（提供 Qwen 建動態事件來源）
//   risk            — 注意 / 處置 / 變更交易（TWSE/TPEx official only）

import { normalizeClockHour, storageDateDaysAgo } from '../src/lib/datetime.js'
import { isTradingDay, resolveLastTradingDayKey } from '../src/lib/market.js'
import { classifyMarketDate } from '../src/lib/twse-holidays.js'
import { normalizeFinancialStatementRows } from '../src/lib/finmindPeriodUtils.js'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import {
  normalizeBalanceSheetRow,
  normalizeCashFlowRow,
} from '../src/lib/dataAdapters/finmindFundamentalsMapper.js'
import {
  FINMIND_DATASET_KEYS,
  getDatasetPublishWindow,
  getFinMindDatasetConfig,
} from '../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { getInstrumentMarketKey } from '../src/lib/instrumentTypes.js'
import { fetchInstitutionalFromOfficialSourceResult } from '../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { fetchMarginFromOfficialSourceResult } from '../src/lib/dataAdapters/twseMarginAdapter.js'
import { fetchRiskFromOfficialSourceResult } from '../src/lib/dataAdapters/twseRiskAdapter.js'
import {
  enumerateCalendarDaysIso,
  formatTaipeiDate,
  formatTaipeiToday,
  normalizeOfficialDate,
  officialFallbackReason,
  resolveDaysRequested,
  resolveQueryRange,
} from '../src/lib/dataAdapters/twseOfficialUtils.js'
import { fetchValuationFromOfficialSourceResult } from '../src/lib/dataAdapters/twseValuationAdapter.js'
import { fetchShareholdingFromOfficial } from '../src/lib/dataAdapters/twseShareholdingAdapter.js'
import {
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from '../src/lib/dataAdapters/sourceAdapter.js'
import {
  getDayCacheCoverage,
  readDayCacheRange,
  writeDayCacheRange,
} from './_lib/finmind-day-cache.js'
import { FINMIND_SERVER_CACHE_STALE_MS } from './_lib/finmind-server-cache.js'

// Wave 6.2.1 — datasets with a single row per stock-date that benefit from
// the day-cache primitive (Wave 6.1). News is excluded because TaiwanStockNews
// has multiple rows per date. Quarterly / monthly / snapshot datasets continue
// to use the legacy range-cache.
const DAY_CACHE_ELIGIBLE_DATASETS = new Set([
  'price',
  'institutional',
  'margin',
  'valuation',
  'shareholding',
])

// Preserve the existing size threshold for the publish-window today-only
// exception. Historical unknown days always force refresh, regardless of ratio.
const DAY_CACHE_COVERAGE_THRESHOLD = 0.9

// Wave 6.4a R8 (Codex 2026-05-18): how long after a dataset's publishWindowTPE
// to treat today's row as still uncertain. Covers the gap between FinMind
// declaring data ready and the upstream actually returning the final row
// (60 min is generous but conservative for quota-vs-correctness trade-off).
const PUBLISH_WINDOW_GRACE_MINUTES = 60

const FINMIND_RETRY_ATTEMPTS = 3
const FINMIND_RETRY_DELAY_MS = 300
// Server-side disk cache lives on persistent VM filesystem. Vercel serverless functions
// would lose this between invocations (read-only FS + ephemeral /tmp), so cache_ok=1 is
// only meaningful for the VM deployment (jcv-dev / bigstock). Vercel is currently
// disconnected per CLAUDE.md; if it ever re-enables, this directory must move to a
// shared store (Redis / GCS) before relying on cache_ok in that environment.
// 2026-06-01: the dedicated override unblocks parallel-fork test isolation.
// STORAGE_LOCAL_DATA_DIR keeps the VM cache stable across release cwd changes.
export function resolveFinmindPriceCacheDir() {
  return path.resolve(resolveStorageDataDir('FINMIND_CACHE_DIR', 'finmind-cache'))
}

const FINMIND_PRICE_CACHE_DIR = resolveFinmindPriceCacheDir()
const TWSE_STOCK_DAY_URL = 'https://www.twse.com.tw/exchangeReport/STOCK_DAY'
const TPEX_STOCK_DAY_URL = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock'
const DEFAULT_SHAREHOLDING_SOURCE = 'official-first'
const SHAREHOLDING_OFFICIAL_TIMEOUT_MS = 6000
const SHAREHOLDING_MAX_RANGE_FANOUT_DAYS = 92
const OFFICIAL_FIRST_TIMEOUT_MS = 6000

const OFFICIAL_FIRST_FETCHERS = Object.freeze({
  institutional: fetchInstitutionalFromOfficialSourceResult,
  valuation: fetchValuationFromOfficialSourceResult,
  margin: fetchMarginFromOfficialSourceResult,
  risk: fetchRiskFromOfficialSourceResult,
})

function recordOfficialSilentDrop(entry, options = {}) {
  return recordSilentDrop(entry, { ...options, quiet: options.quiet ?? true })
}

// Audit Phase 1 R1 (Codex B1) — `new Date().toISOString().slice(0, 10)`
// in defaultStartDate / getTwseStockDayMonth returns UTC date, shifting
// the API window by one day during the 00:00–08:00 Taipei window.
// Local helper avoids importing client-side `formatTaipeiDate` into a
// Node.js API module.
function formatTaipeiYmd(date = new Date()) {
  const target = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function sortByDateDesc(rows = []) {
  return [...rows].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
}

function toRevenueMonthInfo(row) {
  const year = toNullableNumber(row?.revenue_year ?? row?.revenueYear)
  const month = toNullableNumber(row?.revenue_month ?? row?.revenueMonth)
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null
  const paddedMonth = String(month).padStart(2, '0')
  return {
    year,
    month,
    label: `${year}-${paddedMonth}`,
    periodDate: `${year}-${paddedMonth}-01`,
  }
}

function sortRevenueRowsDesc(rows = []) {
  return [...rows].sort((left, right) => {
    const leftInfo = toRevenueMonthInfo(left)
    const rightInfo = toRevenueMonthInfo(right)
    if (leftInfo && rightInfo) {
      if (leftInfo.year !== rightInfo.year) return rightInfo.year - leftInfo.year
      if (leftInfo.month !== rightInfo.month) return rightInfo.month - leftInfo.month
    }
    return String(right?.date || '').localeCompare(String(left?.date || ''))
  })
}

// transformInstitutional / transformMarginTrading are imported from
// ./_lib/chips/finmind-cross-source.js (single source of truth shared with the
// chips correctness cron). sortByDateDesc stays here for the other transforms below.

function transformValuation(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      per: toNullableNumber(row.PER),
      pbr: toNullableNumber(row.PBR),
      dividendYield: toNullableNumber(row.dividend_yield),
    }))
  )
}

function pivotStatementRows(rows = [], { revenueRows = [] } = {}) {
  const byDate = {}
  for (const row of rows) {
    if (!row?.date) continue
    const type = String(row.type || row.origin_name || '').trim()
    if (!type) continue
    const value = toNullableNumber(row.value)
    if (value == null) continue
    if (!byDate[row.date]) byDate[row.date] = { date: row.date }
    byDate[row.date][type] = value
  }
  return normalizeFinancialStatementRows(sortByDateDesc(Object.values(byDate)), revenueRows)
}

function transformBalanceSheet(rows = []) {
  return pivotStatementRows(rows).map(normalizeBalanceSheetRow).filter(Boolean)
}

function transformCashFlow(rows = []) {
  return pivotStatementRows(rows).map(normalizeCashFlowRow).filter(Boolean)
}

function transformDividend(rows = []) {
  return sortByDateDesc(
    rows.map((row) => {
      const cashDividend = toNullableNumber(row.CashEarningsDistribution)
      const stockDividend = toNullableNumber(row.StockEarningsDistribution)
      return {
        date: row.date,
        year: String(row.year || '').trim() || null,
        cashDividend,
        stockDividend,
        totalDividend:
          cashDividend != null || stockDividend != null
            ? (cashDividend ?? 0) + (stockDividend ?? 0)
            : null,
        exDividendDate: row.CashExDividendTradingDate || null,
        exRightsDate: row.StockExDividendTradingDate || null,
        announcementTime: row.AnnouncementTime || null,
      }
    })
  )
}

function transformDividendResult(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      beforePrice: toNullableNumber(row.before_price),
      afterPrice: toNullableNumber(row.after_price),
      dividendValue: toNullableNumber(row.stock_and_cache_dividend),
      dividendType: String(row.stock_or_cache_dividend || '').trim() || null,
      referencePrice: toNullableNumber(row.reference_price),
      openPrice: toNullableNumber(row.open_price),
      maxPrice: toNullableNumber(row.max_price),
      minPrice: toNullableNumber(row.min_price),
    }))
  )
}

function transformCapitalReductionReferencePrice(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      closingPriceOnLastTradingDay: toNullableNumber(row.ClosingPriceonTheLastTradingDay),
      postReductionReferencePrice: toNullableNumber(row.PostReductionReferencePrice),
      openingReferencePrice: toNullableNumber(row.OpeningReferencePrice),
      exRightReferencePrice: toNullableNumber(row.ExrightReferencePrice),
      limitUp: toNullableNumber(row.LimitUp),
      limitDown: toNullableNumber(row.LimitDown),
      reasonForCapitalReduction: String(row.ReasonforCapitalReduction || '').trim() || null,
    }))
  )
}

function transformMonthlyRevenue(rows = []) {
  return sortRevenueRowsDesc(
    rows.map((row) => {
      const monthInfo = toRevenueMonthInfo(row)
      const announcedAt = String(row.date || '').trim() || null
      return {
        // FinMind revenue row `date` is the announcement month. Downstream
        // consumers care about the actual revenue month, so normalize `date`
        // to the owned month and keep the original announcement date separately.
        date: monthInfo?.periodDate || announcedAt,
        announcedAt,
        revenueMonth: monthInfo?.month ?? row.revenue_month ?? null,
        revenueYear: monthInfo?.year ?? row.revenue_year ?? null,
        revenuePeriod: monthInfo?.label || null,
        revenue: toNullableNumber(row.revenue),
        revenueYoY: toNullableNumber(row.revenue_year_growth_rate),
        revenueMoM: toNullableNumber(row.revenue_month_growth_rate),
      }
    })
  )
}

function transformShareholding(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      stockName: String(row.stock_name || '').trim() || null,
      foreignShares: toNullableNumber(row.ForeignInvestmentShares),
      foreignRemainingShares: toNullableNumber(row.ForeignInvestmentRemainingShares),
      foreignShareRatio: toNullableNumber(row.ForeignInvestmentSharesRatio),
      foreignRemainRatio: toNullableNumber(row.ForeignInvestmentRemainRatio),
      foreignUpperLimitRatio: toNullableNumber(row.ForeignInvestmentUpperLimitRatio),
      sharesIssued: toNullableNumber(row.NumberOfSharesIssued),
      declaredAt: row.RecentlyDeclareDate || null,
      note: String(row.note || '').trim() || null,
    }))
  )
}

function transformNews(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      title: String(row.title || '').trim(),
      description: String(row.description || '').trim(),
      link: String(row.link || '').trim() || null,
      source: String(row.source || '').trim() || null,
    }))
  )
}

function transformRisk(rows = []) {
  return Array.isArray(rows) ? rows : []
}

function transformPrice(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      code: String(row.stock_id || '').trim() || null,
      open: toNullableNumber(row.open),
      high: toNullableNumber(row.max),
      low: toNullableNumber(row.min),
      close: toNullableNumber(row.close),
      spread: toNullableNumber(row.spread),
      volume: toNullableNumber(row.Trading_Volume),
    }))
  )
}

function transformCloseOnlyPrice(rows = []) {
  return sortByDateDesc(
    rows
      .map((row) => ({
        date: row.date,
        code: String(row.stock_id || row.code || '').trim() || null,
        close: toNullableNumber(row.close),
      }))
      .filter((row) => row.date && Number.isFinite(row.close))
  )
}

function isCacheOkAllowed(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim())
}

function isValidCacheCode(code = '') {
  return /^[0-9A-Z]{4,6}$/i.test(String(code || '').trim())
}

function filterRowsByDateRange(rows = [], { startDate = '', endDate = '' } = {}) {
  return rows.filter((row) => {
    const date = String(row?.date || '').trim()
    if (!date) return false
    if (startDate && date < startDate) return false
    if (endDate && date > endDate) return false
    return true
  })
}

function parseNumberValue(value) {
  const normalized = String(value ?? '')
    .replace(/,/g, '')
    .trim()
  const number = Number(normalized)
  return Number.isFinite(number) ? number : 0
}

function parseTwseRocDate(value = '') {
  const [year, month, day] = String(value || '').split('/')
  const rocYear = Number(year)
  const monthNumber = Number(month)
  const dayNumber = Number(day)
  if (!Number.isFinite(rocYear) || !Number.isFinite(monthNumber) || !Number.isFinite(dayNumber)) {
    return ''
  }
  return `${rocYear + 1911}-${String(monthNumber).padStart(2, '0')}-${String(dayNumber).padStart(2, '0')}`
}

function getTwseStockDayMonth({ endDate = '' } = {}) {
  const source = String(endDate || '').trim() || formatTaipeiYmd()
  return `${source.replaceAll('-', '').slice(0, 6)}01`
}

function getTpexStockDayMonthDate({ endDate = '' } = {}) {
  const monthStart = getTwseStockDayMonth({ endDate })
  return `${monthStart.slice(0, 4)}/${monthStart.slice(4, 6)}/${monthStart.slice(6, 8)}`
}

function normalizeTpexFieldLabel(value = '') {
  return String(value || '')
    .replace(/\s+/g, '')
    .trim()
}

function findTpexFieldIndex(fields = [], labels = [], fallbackIndex = -1) {
  if (Array.isArray(fields) && fields.length > 0) {
    for (const label of labels) {
      const normalizedLabel = normalizeTpexFieldLabel(label)
      const index = fields.findIndex((field) => normalizeTpexFieldLabel(field) === normalizedLabel)
      if (index >= 0) return index
    }
    return -1
  }
  return fallbackIndex
}

async function readPriceCacheRows(code, { startDate = '', endDate = '' } = {}) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  if (!isValidCacheCode(normalizedCode)) return []

  try {
    const filePath = path.join(FINMIND_PRICE_CACHE_DIR, `price-${normalizedCode}.json`)
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return filterRowsByDateRange(parsed, { startDate, endDate })
  } catch {
    return []
  }
}

function safeServerCachePart(value = '', fallback = 'na') {
  return (
    String(value || '')
      .trim()
      .replace(/[^0-9A-Za-z._-]/g, '_') || fallback
  )
}

function getServerCachePath(dataset, code, { startDate = '', endDate = '' } = {}) {
  return path.join(
    FINMIND_PRICE_CACHE_DIR,
    `api-${safeServerCachePart(dataset)}-${safeServerCachePart(code)}-${safeServerCachePart(
      startDate
    )}-${safeServerCachePart(endDate)}.json`
  )
}

// PR-1 validates the market envelope only. Dataset-specific row schemas are a follow-up.
const FINMIND_MARKET_CACHE_SCHEMA_VERSION = 1
const PRIVATE_CACHE_KEYS = ['dossier', 'fallbackSnapshot', 'portfolioId', 'targetsEntry']
const isCacheObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const hasPrivateCacheKey = (value) =>
  isCacheObject(value) && PRIVATE_CACHE_KEYS.some((key) => Object.hasOwn(value, key))
const isCacheTimestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value))

// Recompute the allowed gaps before replay. Historical provider misses are
// valid only in this bounded cache, never as persistent empty day markers.
function cacheableShareholdingCoverage(payload, coverage) {
  const keys = ['missingDays', 'providerMissingDays', 'finmindDays']
  if (Object.keys(coverage).some((key) => !keys.includes(key))) return null
  if (!isCacheTimestamp(payload.fetchedAt)) return null
  const now = new Date(payload.fetchedAt)
  const endDate = payload.endDate || formatTaipeiDate(now)
  const startDate = payload.startDate
  const days = computeInclusiveDayCount(startDate, endDate)
  if (days < 2 || days > SHAREHOLDING_MAX_RANGE_FANOUT_DAYS || endDate > formatTaipeiDate(now))
    return null
  const { missingDays, rows } = getDayCacheCoverage('shareholding', payload.data, {
    startDate,
    endDate,
    now,
  })
  if (rows.length !== payload.data.length) return null
  const sameDates = (actual, expected) =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((date, i) => date === expected[i])
  if (!sameDates(coverage.missingDays, missingDays)) return null
  const providerMissingDays = missingDays.filter((date) => needsShareholdingRecovery(date, endDate))
  if (providerMissingDays.includes(resolveLastTradingDayKey(endDate))) return null
  if (!sameDates(coverage.providerMissingDays ?? [], providerMissingDays)) return null
  const finmindDays = coverage.finmindDays ?? []
  const present = new Set(rows.map((row) => row.date))
  if (
    !Array.isArray(finmindDays) ||
    new Set(finmindDays).size !== finmindDays.length ||
    !finmindDays.every((day) => present.has(day))
  )
    return null
  if (
    !finmindDays.length &&
    !providerMissingDays.length &&
    (payload.source !== 'shareholding-cache-stitched' ||
      missingDays.length ||
      payload.provenance?.fallbackReason !== null)
  )
    return null
  return {
    missingDays,
    ...(providerMissingDays.length ? { providerMissingDays } : {}),
    ...(finmindDays.length ? { finmindDays: [...finmindDays] } : {}),
  }
}

// Return a projection so disk extensions never become wire fields.
function completeMarketCacheRangeCoverage(payload) {
  const coverage = payload.rangeCoverage
  if (!isCacheObject(coverage)) return null
  if (!Array.isArray(payload.errors) || payload.errors.length !== 0) return null
  const isEmptyList = (value) => Array.isArray(value) && value.length === 0
  if (payload.dataset === 'shareholding') {
    if (
      ![
        'shareholding-cache-stitched',
        'shareholding-range',
        'official-shareholding',
        'finmind',
      ].includes(payload.source)
    )
      return null
    return cacheableShareholdingCoverage(payload, coverage)
  }
  if (payload.dataset !== 'margin' || !['official-margin', 'finmind'].includes(payload.source))
    return null
  // Auto-market may select positive TPEx/FinMind rows while retaining the
  // completed TWSE probe separately. It is not the selected provider's coverage.
  const healthyTwseProbe =
    (payload.provenance?.source === 'tpex' ||
      (payload.source === 'finmind' &&
        payload.provenance?.source === 'finmind' &&
        payload.provenance?.fallbackReason === null)) &&
    Array.isArray(coverage.errors) &&
    coverage.errors.length === 0
  const keys = [
    ...(healthyTwseProbe ? ['errors'] : []),
    'source',
    'requestedDays',
    'attempted',
    'succeeded',
    'absence',
    'failed',
    'notAttempted',
    'stopReason',
  ]
  if (Object.keys(coverage).some((key) => !keys.includes(key))) return null
  if (
    coverage.source !== 'twse' ||
    (payload.provenance?.source !== 'twse' && !healthyTwseProbe) ||
    coverage.stopReason !== null
  )
    return null
  if (!isEmptyList(coverage.failed) || !isEmptyList(coverage.notAttempted)) return null
  if (!isCacheTimestamp(payload.fetchedAt)) return null
  const endDate = payload.endDate || formatTaipeiDate(new Date(payload.fetchedAt))
  const expectedDays = enumerateCalendarDaysIso(payload.startDate, endDate)
  if (
    expectedDays.length === 0 ||
    expectedDays[0] !== payload.startDate ||
    expectedDays.at(-1) !== endDate
  )
    return null
  if (
    !['requestedDays', 'attempted', 'succeeded'].every(
      (key) =>
        Array.isArray(coverage[key]) &&
        coverage[key].length === expectedDays.length &&
        coverage[key].every((day, index) => day === expectedDays[index])
    )
  )
    return null
  if (
    coverage.absence !== undefined &&
    (!Array.isArray(coverage.absence) ||
      coverage.absence.some((day) => !expectedDays.includes(day)))
  )
    return null
  return {
    source: 'twse',
    requestedDays: expectedDays,
    attempted: [...expectedDays],
    succeeded: [...expectedDays],
    ...(coverage.absence !== undefined ? { absence: [...coverage.absence] } : {}),
    ...(healthyTwseProbe ? { errors: [] } : {}),
    failed: [],
    notAttempted: [],
    stopReason: null,
  }
}

function isMarketCacheProvenance(payload, dataset) {
  const provenance = payload.provenance
  if (!isCacheObject(provenance) || hasPrivateCacheKey(provenance)) return false
  if (!isCacheTimestamp(payload.fetchedAt) || !isCacheTimestamp(provenance.fetchedAt)) return false
  if (!['live', 'fresh', 'cached'].includes(provenance.freshness)) return false
  if (typeof provenance.preliminary !== 'boolean' || provenance.preliminary) return false
  const reasons = [null, 'twse-failed', 'tpex-failed', 'official-failed']
  if (!reasons.includes(provenance.fallbackReason)) return false
  if (payload.source === 'finmind') {
    if (isOfficialOnlyDataset(getFinMindDatasetConfig(dataset))) return false
    if (
      provenance.fallbackReason !== null &&
      !['institutional', 'margin', 'valuation', 'shareholding'].includes(dataset)
    )
      return false
    return provenance.source === 'finmind'
  }
  if (payload.source === 'shareholding-cache-stitched') {
    return (
      dataset === 'shareholding' &&
      payload.rangeCoverage !== undefined &&
      provenance.source === 'fallback' &&
      provenance.freshness === 'cached'
    )
  }
  if (payload.source === 'shareholding-range') {
    return (
      dataset === 'shareholding' &&
      payload.rangeCoverage?.finmindDays?.length > 0 &&
      provenance.source === 'finmind' &&
      provenance.freshness === 'live'
    )
  }
  if (payload.source === 'official-shareholding' && payload.rangeCoverage !== undefined) {
    return (
      dataset === 'shareholding' &&
      payload.rangeCoverage.providerMissingDays?.length > 0 &&
      payload.rangeCoverage.finmindDays === undefined &&
      ['twse', 'tpex'].includes(provenance.source) &&
      provenance.freshness === 'live'
    )
  }
  if (!['institutional', 'margin', 'valuation', 'shareholding', 'risk'].includes(dataset))
    return false
  return (
    payload.source === `official-${dataset}` &&
    ['twse', 'tpex', 'fallback'].includes(provenance.source) &&
    provenance.fallbackReason === null
  )
}

function isMarketCacheEnvelope(cached, { dataset, code, startDate, endDate }, now) {
  if (!isCacheObject(cached) || hasPrivateCacheKey(cached)) return false
  if (
    cached.marketSchemaVersion !== undefined &&
    cached.marketSchemaVersion !== FINMIND_MARKET_CACHE_SCHEMA_VERSION
  )
    return false
  if (
    typeof cached.ts !== 'number' ||
    !Number.isFinite(cached.ts) ||
    cached.ts > now ||
    now - cached.ts > FINMIND_SERVER_CACHE_STALE_MS
  )
    return false
  const payload = cached.payload
  if (!isCacheObject(payload) || hasPrivateCacheKey(payload)) return false
  if (payload.success !== true || (payload.degraded !== undefined && payload.degraded !== false))
    return false
  if (
    !Array.isArray(payload.data) ||
    payload.data.length === 0 ||
    payload.count !== payload.data.length
  )
    return false
  if (payload.data.some((row) => !isCacheObject(row) || hasPrivateCacheKey(row))) return false
  if (
    payload.dataset !== dataset ||
    payload.code !== code ||
    payload.startDate !== startDate ||
    payload.endDate !== (endDate || null)
  )
    return false
  // Partial/error envelopes are not a complete successful market cache.
  if (payload.isPartial !== undefined && payload.isPartial !== false) return false
  if (payload.errors !== undefined && (!Array.isArray(payload.errors) || payload.errors.length > 0))
    return false
  if (payload.rangeCoverage !== undefined && !completeMarketCacheRangeCoverage(payload))
    return false
  return isMarketCacheProvenance(payload, dataset)
}

async function readServerCachePayload(dataset, code, { startDate = '', endDate = '' } = {}) {
  try {
    const raw = await readFile(getServerCachePath(dataset, code, { startDate, endDate }), 'utf8')
    const parsed = JSON.parse(raw)
    return isMarketCacheEnvelope(parsed, { dataset, code, startDate, endDate }, Date.now())
      ? parsed
      : null
  } catch {
    return null
  }
}

async function writeServerCachePayload({
  dataset,
  code,
  startDate = '',
  endDate = '',
  payload = null,
} = {}) {
  const cached = {
    marketSchemaVersion: FINMIND_MARKET_CACHE_SCHEMA_VERSION,
    ts: Date.now(),
    payload,
  }
  if (!isMarketCacheEnvelope(cached, { dataset, code, startDate, endDate }, cached.ts)) return
  try {
    await mkdir(FINMIND_PRICE_CACHE_DIR, { recursive: true })
    await writeFile(
      getServerCachePath(dataset, code, { startDate, endDate }),
      JSON.stringify(cached),
      'utf8'
    )
  } catch {
    /* best-effort cache */
  }
}

function buildServerCacheHitPayload(cached) {
  const payload = cached.payload
  const provenance = payload.provenance
  return {
    success: true,
    dataset: payload.dataset,
    code: payload.code,
    startDate: payload.startDate,
    endDate: payload.endDate,
    count: payload.count,
    data: payload.data,
    ...(payload.rangeCoverage !== undefined
      ? { errors: [], rangeCoverage: completeMarketCacheRangeCoverage(payload) }
      : {}),
    source: payload.source,
    fetchedAt: payload.fetchedAt,
    provenance: {
      source: provenance.source,
      fetchedAt: provenance.fetchedAt,
      freshness: 'cached',
      preliminary: provenance.preliminary,
      fallbackReason: provenance.fallbackReason,
    },
    cacheHit: true,
    cacheCachedAt: new Date(cached.ts).toISOString(),
  }
}

function isDayCacheEligibleDataset(dataset) {
  return DAY_CACHE_ELIGIBLE_DATASETS.has(String(dataset || '').trim())
}

function getTodayTpeFromNow(now) {
  return formatTaipeiDate(now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date())
}

function hasOnlyTodayMissing(result, { now } = {}) {
  if (!result || !Array.isArray(result.missingDays) || result.missingDays.length === 0) return false
  const todayTpe = getTodayTpeFromNow(now)
  return result.missingDays.every((day) => day === todayTpe)
}

function isDayCacheCoverageSufficient(result, { now, allowMissingToday = false } = {}) {
  if (!result || !result.coverage) return false
  const { has, total } = result.coverage
  if (!Number.isFinite(has) || !Number.isFinite(total) || total <= 0) return false
  // Confirmed closed days alone must not turn an empty chart into a cache hit.
  if (!Array.isArray(result.rows) || result.rows.length === 0) return false
  if (!Array.isArray(result.missingDays)) return false
  // #1294: 90% coverage cannot hide a missing historical trading day.
  // Keep only the existing, bounded publish-window exception for today.
  if (result.missingDays.length > 0) {
    if (!allowMissingToday || !hasOnlyTodayMissing(result, { now })) return false
  }
  return has >= Math.ceil(total * DAY_CACHE_COVERAGE_THRESHOLD)
}

function isCachedRangeComplete(dataset, rows, { startDate, endDate, now }) {
  // Price shortcuts run outside the publish window. A calendar-closed today
  // has no pending price row; check through yesterday without changing the
  // day-cache reader's today-only publish-window exception for other datasets.
  const todayTpe = getTodayTpeFromNow(now)
  let coverageEndDate = endDate
  if (dataset === 'price' && endDate === todayTpe && !isTradingDay(todayTpe)) {
    const yesterday = new Date(`${todayTpe}T00:00:00Z`)
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    coverageEndDate = yesterday.toISOString().slice(0, 10)
  }
  return isDayCacheCoverageSufficient(
    getDayCacheCoverage(dataset, rows, { startDate, endDate: coverageEndDate, now }),
    { now }
  )
}

function buildDayCacheHitPayload({ dataset, code, startDate, endDate, dayCacheResult }) {
  const cachedAt = new Date(dayCacheResult.newestTs || Date.now()).toISOString()
  return {
    success: true,
    dataset,
    code,
    startDate,
    endDate: endDate || null,
    count: dayCacheResult.rows.length,
    data: dayCacheResult.rows,
    ...(dayCacheResult.officialDiagnostics?.length
      ? { officialDiagnostics: dayCacheResult.officialDiagnostics }
      : {}),
    ...(dayCacheResult.officialDiagnosticsTruncated ? { officialDiagnosticsTruncated: true } : {}),
    source: 'day-cache-hit',
    fetchedAt: cachedAt,
    cacheHit: true,
    coverage: dayCacheResult.coverage,
    missingDays: dayCacheResult.missingDays,
    provenance: buildApiSourceProvenance({
      source: 'finmind',
      fetchedAt: cachedAt,
      cached: true,
    }),
  }
}

async function fetchTwseStockDayPriceRows(code, { startDate = '', endDate = '' } = {}) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  if (!isValidCacheCode(normalizedCode)) return []

  try {
    const searchParams = new URLSearchParams({
      response: 'json',
      date: getTwseStockDayMonth({ endDate }),
      stockNo: normalizedCode,
    })
    const response = await fetch(`${TWSE_STOCK_DAY_URL}?${searchParams.toString()}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) return []

    const payload = await response.json().catch(() => ({}))
    if (String(payload?.stat || '').toUpperCase() !== 'OK' || !Array.isArray(payload?.data)) {
      return []
    }

    return filterRowsByDateRange(
      payload.data
        .map((row) => {
          const date = parseTwseRocDate(row?.[0])
          if (!date) return null
          return {
            date,
            stock_id: normalizedCode,
            Trading_Volume: parseNumberValue(row?.[1]),
            Trading_money: parseNumberValue(row?.[2]),
            open: parseNumberValue(row?.[3]),
            max: parseNumberValue(row?.[4]),
            min: parseNumberValue(row?.[5]),
            close: parseNumberValue(row?.[6]),
            spread: parseNumberValue(row?.[7]),
            Trading_turnover: parseNumberValue(row?.[8]),
          }
        })
        .filter(Boolean),
      { startDate, endDate }
    )
  } catch {
    return []
  }
}

function normalizeTpexStockDayRows(payload, normalizedCode, { startDate = '', endDate = '' } = {}) {
  const tables = Array.isArray(payload?.tables) ? payload.tables : []
  const table = tables.find((entry) => Array.isArray(entry?.data))
  const rows = Array.isArray(table?.data) ? table.data : []
  const fields = Array.isArray(table?.fields) ? table.fields : []
  const dateIndex = findTpexFieldIndex(fields, ['日 期', '日期'], 0)
  // Fail CLOSED on the close column: if TPEx omits/renames the 收盤 label we do NOT
  // positionally guess an index (a column reorder would surface a wrong price). -1 drops
  // the row → empty rescue → falls through to live FinMind, which is the safe degraded
  // posture (deep-scan R4 / units discipline). Date keeps positional 0 (always first).
  const closeIndex = findTpexFieldIndex(fields, ['收盤'], -1)
  // TPEx volume and money units are not part of this degraded rescue contract.
  // The only downstream need is historical close.

  return filterRowsByDateRange(
    rows
      .map((row) => {
        if (!Array.isArray(row)) return null
        const date = parseTwseRocDate(row?.[dateIndex])
        if (!date) return null
        const close = parseNumberValue(row?.[closeIndex])
        if (!(close > 0)) return null
        return {
          date,
          stock_id: normalizedCode,
          close,
        }
      })
      .filter(Boolean),
    { startDate, endDate }
  )
}

async function fetchTpexStockDayPriceRows(code, { startDate = '', endDate = '' } = {}) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  if (!isValidCacheCode(normalizedCode)) return []

  try {
    const searchParams = new URLSearchParams({
      code: normalizedCode,
      date: getTpexStockDayMonthDate({ endDate }),
      response: 'json',
    })
    const response = await fetch(`${TPEX_STOCK_DAY_URL}?${searchParams.toString()}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) return []

    const payload = await response.json().catch(() => ({}))
    const stat = String(payload?.stat || '')
      .trim()
      .toLowerCase()
    if (stat && stat !== 'ok') return []

    return normalizeTpexStockDayRows(payload, normalizedCode, { startDate, endDate })
  } catch {
    return []
  }
}

function resolvePriceFallbackMarketContext({ market = 'auto', instrumentType = '' } = {}) {
  const marketKey = getInstrumentMarketKey({ market: readQueryValue(market) })
  if (marketKey !== 'auto') return marketKey

  const instrumentMarketKey = getInstrumentMarketKey({
    instrumentType: readQueryValue(instrumentType),
  })
  if (instrumentMarketKey !== 'auto') return instrumentMarketKey

  return 'auto'
}

async function fetchOfficialStockDayPriceRows(code, options = {}) {
  const market = normalizeMarketContext(options?.market)
  if (market === 'otc') {
    return {
      rows: await fetchTpexStockDayPriceRows(code, options),
      source: 'tpex-stock-day',
      priceShape: 'close-only',
    }
  }

  const twseRows = await fetchTwseStockDayPriceRows(code, options)
  if (twseRows.length > 0 || market === 'listed') {
    return { rows: twseRows, source: 'twse-stock-day', priceShape: 'ohlcv' }
  }

  const tpexRows = await fetchTpexStockDayPriceRows(code, options)
  if (tpexRows.length > 0) {
    return { rows: tpexRows, source: 'tpex-stock-day', priceShape: 'close-only' }
  }

  return { rows: [], source: 'twse-stock-day', priceShape: 'ohlcv' }
}

function buildPriceCachePayload({
  dataset,
  code,
  startDate,
  endDate,
  rows,
  degraded = false,
  source = 'finmind-cache',
  priceShape = 'ohlcv',
  // PD-8 R1: the live error that forced this fallback; a maintenance refusal is labelled as such
  liveError = null,
}) {
  const maintenance = degraded && isFinMindMaintenanceError(liveError)
  const fallbackReason = maintenance ? FINMIND_MAINTENANCE_REASON : 'cache-fallback'
  const data = priceShape === 'close-only' ? transformCloseOnlyPrice(rows) : transformPrice(rows)
  const fetchedAt = new Date().toISOString()
  return {
    success: true,
    degraded,
    dataset,
    code,
    startDate,
    endDate: endDate || null,
    count: data.length,
    data,
    source,
    fetchedAt,
    provenance: buildApiSourceProvenance({
      source,
      fetchedAt,
      degraded,
      cached: source === 'finmind-cache',
      reason: degraded ? fallbackReason : null,
    }),
    degradedMeta: degraded
      ? {
          reason: fallbackReason,
          liveError: maintenance
            ? FINMIND_MAINTENANCE_LABEL
            : 'live FinMind price request unavailable; using local real price cache',
          hasFallbackSnapshot: true,
          ...(maintenance ? { maintenance: true, resumeAt: liveError.resumeAt || null } : {}),
        }
      : null,
  }
}

const DATASET_TRANSFORMS = {
  price: transformPrice,
  adjustedPrice: transformPrice,
  institutional: transformInstitutional,
  margin: transformMarginTrading,
  valuation: transformValuation,
  financials: pivotStatementRows,
  balanceSheet: transformBalanceSheet,
  cashFlow: transformCashFlow,
  dividend: transformDividend,
  dividendResult: transformDividendResult,
  capitalReductionReferencePrice: transformCapitalReductionReferencePrice,
  revenue: transformMonthlyRevenue,
  shareholding: transformShareholding,
  news: transformNews,
  risk: transformRisk,
}

function isTimeoutLikeError(error) {
  return (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    /timeout|timed out|aborted/i.test(String(error?.message || ''))
  )
}

function buildApiSourceProvenance({
  source = 'finmind',
  fetchedAt = new Date().toISOString(),
  degraded = false,
  cached = false,
  reason = null,
} = {}) {
  return normalizeSourceProvenance({
    source,
    fetchedAt,
    freshness: degraded ? 'fallback' : cached ? 'cached' : 'live',
    preliminary: false,
    fallbackReason: normalizeFallbackReason(reason),
  })
}

function isRetryableFinMindError(error) {
  // #15: a FinMind contract failure (schema / malformed payload, status null) is never retried — checked before the
  // message-based timeout test, which a contract message that happens to say "aborted" would otherwise pass
  if (isFinMindContractError(error)) return false
  // PD-8: the Sunday window is not transient on a retry timescale; the governor would refuse every retry anyway
  if (isFinMindMaintenanceError(error)) return false
  if (isFinMindRateLimitError(error)) return false
  if (isTimeoutLikeError(error)) return true

  const status = Number(error?.status)
  if (!Number.isFinite(status)) return false
  return [408, 425, 500, 502, 503, 504].includes(status)
}

function classifyFinMindDegradedReason(error) {
  // #15: the honest contract reason (`upstream-schema-error` / `upstream-payload-malformed`), never `api-timeout`
  if (isFinMindContractError(error)) return String(error.code).replaceAll('_', '-')
  // PD-8: before the status checks — the maintenance error carries 503 and must not read as api-timeout
  if (isFinMindMaintenanceError(error)) return FINMIND_MAINTENANCE_REASON
  if (isFinMindRateLimitError(error)) return 'quota-exceeded'
  if (isTimeoutLikeError(error)) return 'api-timeout'

  const status = Number(error?.status)
  if (status === 429) return 'quota-exceeded'
  if ([408, 425, 500, 502, 503, 504].includes(status)) return 'api-timeout'
  return ''
}

function getShareholdingSource() {
  const source = String(process.env.VITE_SHAREHOLDING_SOURCE || DEFAULT_SHAREHOLDING_SOURCE)
    .trim()
    .toLowerCase()
  return source === 'finmind-only' ? 'finmind-only' : DEFAULT_SHAREHOLDING_SOURCE
}

async function queryFinMindDatasetWithRetry(
  datasetKey,
  { code, startDate, endDate, requireComplete } = {}
) {
  let attempt = 0

  while (true) {
    try {
      return await queryFinMindDataset(datasetKey, {
        code,
        startDate,
        endDate,
        ...(requireComplete ? { requireComplete } : {}),
      })
    } catch (error) {
      const shouldRetry = isRetryableFinMindError(error) && attempt + 1 < FINMIND_RETRY_ATTEMPTS
      if (!shouldRetry) {
        error.finmindAttempts = attempt + 1
        throw error
      }
      attempt += 1
      await sleep(FINMIND_RETRY_DELAY_MS * attempt)
    }
  }
}

async function fetchShareholdingFromFinMind(
  stockCode,
  { startDate = '', endDate = '', forRecovery = false } = {}
) {
  const rows = await queryFinMindDatasetWithRetry('shareholding', {
    code: stockCode,
    startDate,
    endDate,
    requireComplete: forRecovery,
  })
  if (!forRecovery) return carryFinMindEmptyEvidence(rows, transformShareholding(rows))
  // Check identity before transformation drops stock_id. An empty subrange
  // cannot supply provider-empty evidence for the whole request.
  const matching = rows.filter((row) => row && String(row.stock_id) === stockCode)
  return transformShareholding(matching).filter(
    (row) => row.foreignShares != null || row.foreignShareRatio != null
  )
}

async function fetchFinMindTransformedDataset(
  datasetKey,
  stockCode,
  { startDate = '', endDate = '' } = {}
) {
  const rows = await queryFinMindDatasetWithRetry(datasetKey, {
    code: stockCode,
    startDate,
    endDate,
  })
  const transform = DATASET_TRANSFORMS[datasetKey]
  return carryFinMindEmptyEvidence(rows, transform(rows))
}

function getOfficialFirstFetcher(datasetKey) {
  return OFFICIAL_FIRST_FETCHERS[String(datasetKey || '').trim()] || null
}

function isOfficialOnlyDataset(config = null) {
  return config?.officialOnly === true || !config?.finmindDataset
}

function normalizeMarketContext(value = 'auto') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function resolveOfficialFirstQueryRange({
  startDate = '',
  endDate = '',
  daysRequested = null,
  todayTpe = '',
} = {}) {
  // PR #165 R3 (Codex 2026-05-18): accept an optional `todayTpe` snapshot so
  // the `days=N` resolution path uses the same Asia/Taipei "today" as the
  // handler-start cache/publish-window gates. Falls back to a fresh
  // `formatTaipeiToday()` for direct/internal callers that don't pass it.
  const windowDays = Number(daysRequested)
  const rangeEndDate =
    !endDate && Number.isFinite(windowDays) && windowDays > 1
      ? todayTpe || formatTaipeiToday()
      : endDate
  return {
    ...resolveQueryRange({ startDate, endDate: rangeEndDate, daysRequested }),
    daysRequested,
    endDate: rangeEndDate || endDate || '',
  }
}

/**
 * R8 (Codex 2026-05-18): is `nowDate` inside the publish-uncertainty window
 * for `datasetKey`? "Publish-uncertainty" = today is a trading day (Mon-Fri
 * in TPE) AND the current TPE time is before the dataset's
 * `publishWindowTPE.hour:minute + PUBLISH_WINDOW_GRACE_MINUTES`.
 *
 * Outside this window, today's row in day-cache (if any) can be trusted.
 * Inside the window, the row may be preliminary/stale and we must refresh.
 *
 * Weekends (Sat/Sun TPE): not publish-uncertain (no new data expected).
 * Holidays: not modeled — treated as weekdays here, which is conservative.
 *
 * @param {string} datasetKey
 * @param {Date} nowDate
 * @returns {boolean}
 */
function isInPublishUncertaintyWindow(datasetKey, nowDate) {
  // Weekend in TPE → no publish today → cache trustworthy
  const tpeDateParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    weekday: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(nowDate)
  const tpeLookup = Object.fromEntries(tpeDateParts.map((p) => [p.type, p.value]))
  if (tpeLookup.weekday === 'Sat' || tpeLookup.weekday === 'Sun') return false

  const publishWindow = getDatasetPublishWindow(datasetKey) || {}
  const publishHour = Number(publishWindow.hour)
  const publishMinute = Number(publishWindow.minute)
  // No declared publish window → conservatively treat today as uncertain.
  if (!Number.isFinite(publishHour) && !Number.isFinite(publishMinute)) return true

  // R9 (Codex 2026-05-18): respect `publishWindowTPE.monthDays` applicability.
  // Datasets like `revenue` declare `{ hour: 19, minute: 30, monthDays: [10..15] }`
  // — they only publish on specific month-days. On other days, today is not
  // publish-uncertain regardless of the clock.
  if (Array.isArray(publishWindow.monthDays) && publishWindow.monthDays.length > 0) {
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const monthDay = Number(tpeLookup.day || 0)
    if (!publishWindow.monthDays.includes(monthDay)) return false
  }

  // normalizeClockHour folds the h24 ICU midnight "24" back to 0 (SWEEP-45e), else nowMin
  // becomes 1440+ at 00:xx and the publish-window comparison misfires.
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const nowMin = normalizeClockHour(tpeLookup.hour) * 60 + Number(tpeLookup.minute || 0)
  const publishEndMin =
    (Number.isFinite(publishHour) ? publishHour : 0) * 60 +
    (Number.isFinite(publishMinute) ? publishMinute : 0) +
    PUBLISH_WINDOW_GRACE_MINUTES
  return nowMin < publishEndMin
}

function computeInclusiveDayCount(startDate = '', endDate = '') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return 0
  }
  const start = Date.parse(`${startDate}T00:00:00Z`)
  const end = Date.parse(`${endDate}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0
  return Math.floor((end - start) / 86_400_000) + 1
}

function officialFallbackReasonForProvenance(provenance = {}, market = 'auto') {
  const source = String(provenance?.source || '')
    .trim()
    .toLowerCase()
  const freshness = String(provenance?.freshness || '')
    .trim()
    .toLowerCase()
  const existingFallback = provenance?.fallbackReason ? String(provenance.fallbackReason) : ''
  // Wave 6.4c follow-up (Codex PR #166 R2): only attribute a failure reason
  // when the official attempt actually FAILED. An empty-but-successful
  // response (`source: 'twse'|'tpex'`, `freshness: 'live'`, no
  // fallbackReason) is a legitimate "no rows for this code/date" outcome.
  // Propagating `twse-failed` would mislead observability about upstream
  // health.
  if (source === 'twse' || source === 'tpex') {
    if (freshness === 'fallback' || existingFallback) {
      return officialFallbackReason(source)
    }
    return null
  }
  if (source === 'fallback') {
    // PR #167 R3 P1 + R4 L2 (Codex 2026-05-19): preserve any source-
    // qualified fallback code (`twse-*` or `tpex-*`) so future codes like
    // 'twse-rate-limited' / 'tpex-timeout' aren't silently downgraded.
    // Generic codes ('http-5xx' / 'parse-failed' / 'quota-exhausted')
    // don't tell us WHICH side failed → fall through to market default.
    if (/^(twse|tpex)-/.test(existingFallback)) {
      return existingFallback
    }
    return normalizeMarketContext(market) === 'otc' ? 'tpex-failed' : 'twse-failed'
  }
  return null
}

async function fetchOfficialFirstDataset(
  datasetKey,
  stockCode,
  { startDate = '', endDate = '', market = 'auto', daysRequested = null, todayTpe = '' } = {}
) {
  const config = getFinMindDatasetConfig(datasetKey)
  const officialFetcher = getOfficialFirstFetcher(datasetKey)
  const officialOnly = isOfficialOnlyDataset(config)
  let officialResult = null
  const queryRange = resolveOfficialFirstQueryRange({
    startDate,
    endDate,
    daysRequested,
    todayTpe,
  })
  const finmindEndDate = queryRange.mode === 'range' ? queryRange.endDate : endDate

  // Wave 6.4a (2026-05-18): allow range mode to use the official adapter
  // when it's a margin-style dataset whose adapter loops day-by-day from
  // TWSE. Previously only single-day OR officialOnly paths used the adapter;
  // range mode bypassed it to FinMind, which forced a 3-hour publishWindow
  // lag waiting for FinMind to catch up to TWSE. RANGE_CAPABLE_DATASETS lists
  // adapters that can fan out day-by-day from TWSE without explosive cost.
  // Wave 6.4b (2026-05-18): institutional adapter now supports range mode
  // (mirror of margin: per-day fan-out to TWSE T86 / TPEx insti/dailyTrade,
  // hardErrorCount-based degraded provenance). Same 92-day cap applies.
  // Wave 6.4c (2026-05-18): shareholding adapter now supports range mode
  // (mirror of institutional: per-day fan-out to TWSE MI_QFIIS / TPEx
  // qfii_result.php, hardErrorCount degraded fallback). OpenAPI fallback
  // is skipped in range mode (single-day only).
  //
  // NOTE (Codex PR #166 R1): `shareholding` is in this set INFORMATIONALLY
  // — the actual routing for shareholding goes through `fetchShareholding`
  // (line ~1271 `if (dataset === 'shareholding')`) which has the
  // VITE_SHAREHOLDING_SOURCE=finmind-only override and its own gate logic
  // duplicating `fetchOfficialFirstDataset`. The set membership documents
  // the capability so future refactors that migrate shareholding into the
  // unified `OFFICIAL_FIRST_FETCHERS` flow don't lose the
  // RANGE_CAPABLE classification. Drift surface: gate logic must stay in
  // sync between the two paths until they're unified.
  const RANGE_CAPABLE_DATASETS = new Set(['margin', 'institutional', 'shareholding'])
  // Wave 6.4a R2 (2026-05-18): Codex R2 P2 — the adapter's enumerateCalendarDaysIso
  // caps fan-out at 92 calendar days (R3 bump). Without a matching API-level
  // guard, a 138-day range silently returned 92 official rows marked
  // freshness:'live' (newest cap-truncated). Reject overlong ranges from the
  // adapter path BEFORE calling the fetcher so FinMind handles them (FinMind
  // range fetch has no such cap).
  //
  // Wave 6.4a R3 (Codex 2026-05-18): bumped 90 → 92 to accommodate the
  // `defaultStartDate(N)` off-by-one. The handler subtracts N days then
  // resolveOfficialFirstQueryRange fills endDate as Taipei today, producing
  // N+1 inclusive days. So `days=90` → 91 inclusive. Both adapter cap and
  // this gate raised to 92 (slack of 1 + small buffer) so the common
  // `days=90` request still benefits from the TWSE range adapter.
  const MAX_RANGE_FANOUT_DAYS = 92
  // Wave 6.4b (Codex PR #165 R1 P1.1 + R2 P3): `start_date` only with no
  // `days` / no `end_date` produces queryRange.endDate='' and the adapter
  // falls through to single-day path → returns 1 row instead of the
  // open-ended range the user expects. For RANGE_CAPABLE datasets, fill
  // endDate=todayTpe so the adapter fans out across the requested span.
  // Bounded by the 92-day cap below.
  //
  // R2 P3: prefer the caller-supplied `todayTpe` snapshot (handler-start)
  // so cache/publish-window gates and official fan-out agree on "today"
  // across a midnight TPE crossing inside a single request.
  const effectiveTodayTpe = todayTpe || formatTaipeiToday()
  const isOpenEndedRange =
    queryRange.mode === 'range' &&
    RANGE_CAPABLE_DATASETS.has(datasetKey) &&
    queryRange.startDate &&
    !queryRange.endDate
  // R2 P3 (Codex 2026-05-18): only fill endDate when startDate is in the
  // past or today. If startDate is in the future, leaving endDate empty
  // lets the rest of the flow handle it (adapter single-day fallthrough →
  // FinMind fallback), which preserves existing semantics for callers
  // that pass a forward-looking start_date as a sentinel.
  if (isOpenEndedRange && queryRange.startDate <= effectiveTodayTpe) {
    queryRange.endDate = effectiveTodayTpe
  }
  const rangeFanoutDays = computeInclusiveDayCount(queryRange.startDate, queryRange.endDate)
  const isRangeWithinFanoutCap =
    queryRange.mode !== 'range' || rangeFanoutDays <= MAX_RANGE_FANOUT_DAYS
  if (
    officialFetcher &&
    isRangeWithinFanoutCap &&
    (queryRange.mode === 'single' ||
      officialOnly ||
      (queryRange.mode === 'range' && RANGE_CAPABLE_DATASETS.has(datasetKey)))
  ) {
    // Codex R1 P1.1: pass effective endDate (queryRange.endDate) so adapters
    // that loop day-by-day see both bounds. When caller passes `days=N` only,
    // raw `endDate` is '' but queryRange.endDate is filled by
    // resolveOfficialFirstQueryRange. Without this, the adapter range branch
    // (`startDate < endDate`) silently fell back to single-day.
    const effectiveEndDate = queryRange.mode === 'range' ? queryRange.endDate || endDate : endDate
    const retryProfile = queryRange.mode === 'range' ? 'range' : 'interactive'
    officialResult = await officialFetcher(stockCode, {
      startDate,
      endDate: effectiveEndDate,
      daysRequested,
      market,
      timeoutMs: OFFICIAL_FIRST_TIMEOUT_MS,
      retryProfile,
      silentDropRecorder: recordOfficialSilentDrop,
      // B-032 (full-sweep 2026-05-25): server-side bypass the browser
      // proxy. Adapters that route through `/api/twse-announcement`
      // (twseRiskAdapter) must hit upstream directly when running
      // inside a serverless function; the proxy would self-call.
      transport: 'direct',
    })

    const rangeMetadata = officialResult?.rangeCoverage
      ? { errors: officialResult.errors, rangeCoverage: officialResult.rangeCoverage }
      : {}

    if (Array.isArray(officialResult?.data) && officialResult.data.length > 0) {
      return {
        data: officialResult.data,
        source: `official-${datasetKey}`,
        ...rangeMetadata,
        provenance: officialResult.provenance || buildApiSourceProvenance({ source: 'fallback' }),
      }
    }

    if (officialOnly) {
      return {
        data: [],
        source: `official-${datasetKey}`,
        ...rangeMetadata,
        provenance: officialResult?.provenance || buildApiSourceProvenance({ source: 'fallback' }),
      }
    }
  }

  if (officialOnly) {
    return {
      data: [],
      source: `official-${datasetKey}`,
      provenance: buildApiSourceProvenance({
        source: 'fallback',
        degraded: true,
        reason: 'unsupported-dataset',
      }),
    }
  }

  let data
  try {
    data = await fetchFinMindTransformedDataset(datasetKey, stockCode, {
      startDate,
      endDate: finmindEndDate,
    })
  } catch (error) {
    // Keep the official attempt separate from the subsequent provider failure.
    if (officialResult?.rangeCoverage) {
      error.officialRangeMetadata = {
        errors: officialResult.errors,
        rangeCoverage: officialResult.rangeCoverage,
      }
    }
    throw error
  }
  return {
    data,
    source: 'finmind',
    ...(officialResult?.rangeCoverage
      ? { errors: officialResult.errors, rangeCoverage: officialResult.rangeCoverage }
      : {}),
    provenance: buildApiSourceProvenance({
      source: 'finmind',
      degraded: Boolean(officialResult?.rangeCoverage && officialResult.errors?.length),
      reason: officialFallbackReasonForProvenance(officialResult?.provenance, market),
    }),
  }
}

function needsShareholdingRecovery(date, todayTpe) {
  return date <= todayTpe && classifyMarketDate(date).status !== 'closed'
}

// A pre-fix official range can have live provenance even with silent holes.
// Don't let such a hit bypass repair until the legacy range cache expires.
function hasUnresolvedOfficialShareholding(payload, startDate, endDate, now) {
  if (payload?.source !== 'official-shareholding') return false
  // The cache reader already validated these bounded historical misses.
  if (payload.rangeCoverage?.providerMissingDays?.length) return false
  const days = computeInclusiveDayCount(startDate, endDate)
  if (days < 2 || days > SHAREHOLDING_MAX_RANGE_FANOUT_DAYS) return false
  const { missingDays } = getDayCacheCoverage('shareholding', payload.data, {
    startDate,
    endDate,
    now,
  })
  const todayTpe = formatTaipeiDate(now)
  return missingDays.some((date) => needsShareholdingRecovery(date, todayTpe))
}

// Cron intentionally omits cache_ok. Check both fresh and stitched ranges
// here, before either can publish a partial response as a complete refresh.
async function resolveShareholdingRange(
  stockCode,
  {
    dates,
    cachedRows,
    officialRows,
    officialProvenance,
    officialFailed,
    market,
    publishedThrough,
    effectiveEnd,
    startDate,
    endDate,
  }
) {
  const byDate = new Map(cachedRows.map((row) => [row.date, row]))
  for (const row of officialRows) byDate.set(row.date, row)
  const gaps = [...dates].filter((date) => !byDate.has(date))
  // Keep closed weekday gaps observable (settlement data can appear later),
  // but don't spend quota or fail the nightly job on confirmed closures.
  const needed = gaps.filter((date) => needsShareholdingRecovery(date, publishedThrough))
  if (!gaps.length && !cachedRows.length && officialRows.length) return null
  if (
    !needed.length &&
    !cachedRows.length &&
    !officialRows.errors?.length &&
    officialRows.length &&
    gaps.every((date) => date <= publishedThrough)
  )
    return null

  // Only a query for the exact original range can prove provider absence.
  // Once either source has rows, even a gap spanning both endpoints is a fill.
  let fullData = null
  const supplements = []
  let degradedMeta = null
  if (!byDate.size) {
    fullData = await fetchShareholdingFromFinMind(stockCode, { startDate, endDate })
    for (const row of fullData) byDate.set(row.date, row)
  } else if (needed.length) {
    // One bounded query per stock, including when holes are non-contiguous.
    // An intervening official row or cached day must never be overwritten.
    const pending = new Set(needed)
    try {
      const rows = await fetchShareholdingFromFinMind(stockCode, {
        startDate: needed[0],
        endDate: needed.at(-1),
        forRecovery: true,
      })
      for (const row of rows) {
        if (!pending.delete(row.date)) continue
        byDate.set(row.date, row)
        supplements.push(row)
      }
    } catch (error) {
      const reason = classifyFinMindDegradedReason(error) || 'finmind-failed'
      degradedMeta = buildDegradedPayload({ reason, error }).degradedMeta
    }
  }

  const missingDays = gaps.filter((date) => !byDate.has(date))
  const latest = resolveLastTradingDayKey(
    effectiveEnd < publishedThrough ? effectiveEnd : publishedThrough
  )
  const reason = officialFallbackReasonForProvenance(officialProvenance, market)
  const failedDates = new Map((officialRows.errors || []).map(({ date, reason }) => [date, reason]))
  const providerEmpty = fullData && readFinMindEmptyEvidence(fullData)
  const providerMissingDays = []
  const errors = []
  for (const date of needed) {
    if (byDate.has(date)) continue
    // A failed official lookup is not evidence of a historical absence.
    const failure = officialFailed ? reason || 'official-failed' : failedDates.get(date)
    if (degradedMeta || failure || (date === latest && !providerEmpty)) {
      errors.push({ date, reason: degradedMeta?.reason || failure || 'shareholding-missing' })
    } else if (!providerEmpty) providerMissingDays.push(date)
  }
  if (fullData) {
    // Keep the original array carrying exact-query evidence for the warmer.
    return {
      data: fullData,
      source: 'finmind',
      errors,
      rangeCoverage: {
        missingDays,
        ...(providerMissingDays.length ? { providerMissingDays } : {}),
      },
      provenance: buildApiSourceProvenance({
        source: 'finmind',
        degraded: errors.length > 0,
        reason: providerEmpty && !errors.length ? null : reason,
      }),
    }
  }
  const cached = cachedRows.length > 0
  // An empty supplement does not change the provider of the returned rows.
  const provider = supplements.length ? 'finmind' : officialProvenance?.source
  const closedFailure =
    cached && !needed.length && Boolean(reason) && gaps.every((date) => date <= publishedThrough)
  let source = 'official-shareholding'
  if (supplements.length) source = officialRows.length ? 'shareholding-range' : 'finmind'
  if (cached) source = 'shareholding-cache-stitched'
  return {
    data: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    cacheWriteRows: [...officialRows, ...supplements],
    errors,
    degradedMeta,
    rangeCoverage: {
      missingDays,
      ...(providerMissingDays.length ? { providerMissingDays } : {}),
      ...(supplements.length ? { finmindDays: supplements.map((row) => row.date) } : {}),
    },
    source,
    provenance: buildApiSourceProvenance({
      source: cached ? 'fallback' : provider,
      cached,
      degraded: errors.length > 0 || closedFailure,
      reason: degradedMeta?.reason || (needed.length || closedFailure ? reason : null),
    }),
  }
}

async function fetchShareholding(
  stockCode,
  {
    startDate = '',
    endDate = '',
    market = 'auto',
    todayTpe = '',
    nowDate,
    isInPublishWindow,
    cachedRows = [],
    requestedDates = null,
  } = {}
) {
  const effectiveTodayTpe = todayTpe || formatTaipeiToday()
  const publishedThrough = isInPublishWindow ? storageDateDaysAgo(1, nowDate) : effectiveTodayTpe

  // Wave 6.4c (Codex 2026-05-18): mirror the fetchOfficialFirstDataset
  // open-ended-range fill + 92-day cap for shareholding so the range
  // loop in the adapter gets the same protections as institutional/margin:
  //   - start_date with no end_date: fill effectiveEndDate=todayTpe
  //   - if start_date > todayTpe (future): skip the fill, fall through
  //   - effective range > 92 days: bypass official, route to FinMind
  const effectiveStart = normalizeOfficialDate(startDate) || String(startDate || '').trim()
  let effectiveEnd = normalizeOfficialDate(endDate) || String(endDate || '').trim()
  if (effectiveStart && !effectiveEnd && effectiveStart <= effectiveTodayTpe) {
    effectiveEnd = effectiveTodayTpe
  }
  const rangeFanoutDays = computeInclusiveDayCount(effectiveStart, effectiveEnd)
  const isRange = Boolean(effectiveStart && effectiveEnd && effectiveStart < effectiveEnd)
  const isRangeBeyondCap = isRange && rangeFanoutDays > SHAREHOLDING_MAX_RANGE_FANOUT_DAYS

  // Wave 6.4c R1 (Codex 2026-05-18): preserve the official-attempt provenance
  // so when we fall back to FinMind we can include `fallbackReason` (e.g.
  // 'twse-failed') in the API response. Mirrors `officialFallbackReasonForProvenance`
  // used by fetchOfficialFirstDataset.
  let officialProvenance = null
  let officialRows = []
  let officialFailed = false
  if (!isRangeBeyondCap && getShareholdingSource() !== 'finmind-only') {
    // Fresh warms also skip historical weekends. Keep holiday weekdays
    // eligible for official settlement-only rows, just like cache_ok reads.
    if (isRange && rangeFanoutDays > 0 && !requestedDates) {
      const coverage = getDayCacheCoverage('shareholding', [], {
        startDate: effectiveStart,
        endDate: effectiveEnd,
        now: nowDate,
      })
      if (coverage.coverage.total > 0) requestedDates = new Set(coverage.missingDays)
    }
    try {
      officialRows = await fetchShareholdingFromOfficial(stockCode, {
        startDate: effectiveStart,
        endDate: effectiveEnd || endDate,
        market,
        timeoutMs: SHAREHOLDING_OFFICIAL_TIMEOUT_MS,
        retryProfile: isRange ? 'range' : 'interactive',
        silentDropRecorder: recordOfficialSilentDrop,
        requestedDates: isRange ? requestedDates : undefined,
      })
      // An adapter that skipped the query contributed neither rows nor failures.
      if (
        officialRows.length ||
        officialRows.errors?.length ||
        officialRows.provenance?.source !== 'fallback'
      )
        officialProvenance = officialRows.provenance || null
    } catch (officialError) {
      officialFailed = true
      officialProvenance = {
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: normalizeFallbackReason(officialError) || 'http-5xx',
      }
    }
  }
  // Stay outside the official catch: a FinMind failure must not trigger
  // another full-window query.
  if (isRange && requestedDates) {
    const result = await resolveShareholdingRange(stockCode, {
      dates: requestedDates,
      cachedRows,
      officialRows,
      officialProvenance,
      officialFailed,
      market,
      publishedThrough,
      effectiveEnd,
      startDate,
      endDate,
    })
    if (result) return result
  }
  if (officialRows.length) {
    return {
      data: officialRows,
      source: 'official-shareholding',
      provenance: officialProvenance || buildApiSourceProvenance({ source: 'fallback' }),
    }
  }

  const data = await fetchShareholdingFromFinMind(stockCode, { startDate, endDate })
  const fallbackReason = officialFallbackReasonForProvenance(officialProvenance, market)
  return {
    data,
    source: 'finmind',
    provenance: buildApiSourceProvenance({
      source: 'finmind',
      ...(fallbackReason ? { reason: fallbackReason } : {}),
    }),
  }
}

function publicFinMindError(error) {
  if (isFinMindContractError(error))
    return error.code === 'upstream_schema_error'
      ? 'FinMind upstream schema error'
      : 'FinMind upstream payload malformed'
  if (isFinMindMaintenanceError(error)) return FINMIND_MAINTENANCE_LABEL
  if (classifyFinMindDegradedReason(error) === 'quota-exceeded') return 'FinMind quota exceeded'
  if (classifyFinMindDegradedReason(error) === 'api-timeout') return 'FinMind upstream unavailable'
  return 'FinMind upstream request failed'
}

function buildDegradedPayload({ dataset, code, startDate, endDate, reason, error, fetchedAt }) {
  return {
    success: true,
    degraded: true,
    dataset,
    code,
    startDate,
    endDate: endDate || null,
    count: 0,
    data: [],
    source: 'finmind-degraded',
    fetchedAt,
    provenance: buildApiSourceProvenance({ source: 'finmind', fetchedAt, degraded: true, reason }),
    degradedMeta: {
      reason,
      liveError: publicFinMindError(error),
      attempts: error.finmindAttempts || 1,
      fallbackAt: null,
      snapshotDate: null,
      snapshotPath: null,
      hasFallbackSnapshot: false,
      ...(isFinMindMaintenanceError(error)
        ? { maintenance: true, resumeAt: error.resumeAt || null }
        : {}),
    },
    fallbackSnapshot: null,
  }
}

export async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const {
    dataset,
    code,
    start_date,
    end_date,
    cache_ok,
    market,
    instrument_type,
    instrumentType,
    type,
    days,
    window_days,
  } = req.query
  // Only advertise datasets this public endpoint can actually serve: a registry key
  // without a DATASET_TRANSFORMS entry (e.g. the cron-only 'split' / 'parValueChange'
  // total-return oracle datasets) is rejected below at :1330, so it must not appear in
  // the `available` list a client reads to decide what to call (Codex review B6).
  const available = FINMIND_DATASET_KEYS.filter(
    (key) => typeof DATASET_TRANSFORMS[key] === 'function'
  )

  if (!dataset || !code) {
    return res.status(400).json({
      error: '需要 dataset 和 code 參數',
      available,
      example: '/api/finmind?dataset=institutional&code=2308&start_date=2026-03-01',
    })
  }

  const config = getFinMindDatasetConfig(dataset)
  const transform = DATASET_TRANSFORMS[dataset]
  if (!config || typeof transform !== 'function') {
    return res.status(400).json({
      error: `不支援的 dataset: ${dataset}`,
      available,
    })
  }

  const requestedWindowDays = resolveRequestedWindowDays({
    days,
    windowDays: window_days,
    defaultDays: config.defaultWindowDays,
  })
  const startDate =
    String(start_date || '').trim() ||
    (config.requestKind === 'snapshot' ? '' : defaultStartDate(requestedWindowDays))
  const endDate = String(end_date || '').trim()
  const daysRequested = resolveDaysRequested({
    days,
    window_days,
    start_date,
    end_date,
  })
  const cacheOk = isCacheOkAllowed(cache_ok)
  const priceCacheOk = dataset === 'price' && cacheOk
  const priceFallbackMarket = resolvePriceFallbackMarketContext({
    market,
    instrumentType: instrument_type || instrumentType || type,
  })

  // Wave 6.4a R8 P3 (Codex 2026-05-18): reject malformed ranges where
  // start_date > end_date. Previously they could still hit legacy cache via
  // an exact match key and serve unrelated data. Lexicographic compare is
  // valid for properly-formatted YYYY-MM-DD strings; malformed/zero-padding
  // issues fall through to the API's existing parse error path.
  if (
    startDate &&
    endDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(endDate) &&
    startDate > endDate
  ) {
    return res.status(400).json({
      success: false,
      error: 'start_date must be on or before end_date',
      dataset,
      code,
      startDate,
      endDate,
    })
  }

  // Wave 6.4a R6/R7/R8 (Codex 2026-05-18): hoist one handler-start `nowDate` /
  // `todayTpe` so the publish-window gate is consistent across the day-cache
  // gate, legacy server cache read/write, price-cache fallback, AND the
  // degraded catch fallback. R7 derives an `effectiveEndDate`: for `days=N`
  // requests, the raw query `endDate` is empty but the resolver expands to
  // "ending today TPE." Using raw endDate would let `days=N` requests
  // bypass the publish-window guard. We pick `todayTpe` when the caller
  // asked for a multi-day window with no explicit end.
  //
  // R8 made `isInPublishWindow` publish-time aware: the bypass now only
  // fires when the request includes today AND we're inside the
  // publish-uncertainty window for the dataset (before publishWindowTPE
  // + 60min grace, on a TPE weekday). Outside that window, today's row in
  // day-cache is trustworthy and quota is preserved. Replaces R7's
  // blanket-bypass which forced every today-inclusive read to FinMind
  // (~31-41 calls per cold dashboard load).
  const nowDate = new Date()
  const todayTpe = formatTaipeiDate(nowDate)
  const effectiveEndDate =
    endDate ||
    (startDate && startDate <= todayTpe && isDayCacheEligibleDataset(dataset)
      ? todayTpe
      : Number.isFinite(requestedWindowDays) && requestedWindowDays > 1
        ? todayTpe
        : '')
  const isTodayInclusive = Boolean(effectiveEndDate && effectiveEndDate >= todayTpe)
  const isInPublishWindow = isTodayInclusive && isInPublishUncertaintyWindow(dataset, nowDate)

  let cachedShareholdingRows = []
  let shareholdingRequestedDates = null
  if (cacheOk) {
    // Wave 6.2.1: try day-cache first for row-per-date eligible datasets.
    // Day-cache assembles per-day files into the requested range, allowing
    // a single-day warmer to satisfy multi-day UI reads (closes the R5
    // cache-key-mismatch risk from Wave 6.1).
    //
    // Codex Round 5 (2026-06-15): during the publish window, a warmed range
    // with ONLY today's file missing is usable. Refetching the whole official
    // range before today's row exists just turns a cacheable dashboard load
    // into a cold per-day fan-out. Still bypass when today's row is present
    // in cache (`missingDays=[]`) because that row may be preliminary/stale.
    const dayCacheEndDate = endDate || effectiveEndDate
    if (isDayCacheEligibleDataset(dataset) && startDate && dayCacheEndDate) {
      const dayCacheResult = await readDayCacheRange(FINMIND_PRICE_CACHE_DIR, dataset, code, {
        startDate,
        endDate: dayCacheEndDate,
        now: nowDate,
      })
      if (dataset === 'shareholding') {
        // Reuse positive historical rows even when unknown dates prevent a
        // whole-window hit. Today/future rows must go through publish policy.
        cachedShareholdingRows = (dayCacheResult?.rows || []).filter((row) => row.date < todayTpe)
        const coverage = getDayCacheCoverage(dataset, cachedShareholdingRows, {
          startDate,
          endDate: dayCacheEndDate,
          now: nowDate,
        })
        // The adapter also accepts legacy date forms that the ISO day-cache
        // cannot enumerate. An unenumerable range is not an empty allowlist.
        shareholdingRequestedDates =
          coverage.coverage.total > 0 ? new Set(coverage.missingDays) : null
      }
      const allowMissingToday =
        isInPublishWindow && hasOnlyTodayMissing(dayCacheResult, { now: nowDate })
      const canServeDayCache =
        (!isInPublishWindow || allowMissingToday) &&
        isDayCacheCoverageSufficient(dayCacheResult, { now: nowDate, allowMissingToday })
      if (dayCacheResult && canServeDayCache) {
        return res.status(200).json(
          buildDayCacheHitPayload({
            dataset,
            code,
            startDate,
            endDate: dayCacheEndDate,
            dayCacheResult,
          })
        )
      }
    }

    // Wave 6.4a R5/R6 (Codex 2026-05-18): legacy exact-range server cache has
    // no publish-window awareness or per-day metadata. If endDate falls inside
    // the publish-uncertainty window (today TPE or later), skip the legacy
    // cache entirely so the route reaches upstream. Otherwise the legacy
    // cache can serve a stale partial range written earlier the same day
    // (or by a pre-R5 deploy), suppressing the refresh the R3/R4 work was
    // supposed to force.
    if (!isInPublishWindow) {
      const cached = await readServerCachePayload(dataset, code, { startDate, endDate })
      if (
        cached &&
        !hasUnresolvedOfficialShareholding(cached.payload, startDate, dayCacheEndDate, nowDate)
      ) {
        // Exact-range replay keeps its existing bounded TTL. It does not
        // assert per-day absence or turn unknown dates into cache markers.
        return res.status(200).json(buildServerCacheHitPayload(cached))
      }
    }
  }

  // Wave 6.4a R6 (Codex 2026-05-18): price-specific fallback paths
  // (`readPriceCacheRows` and official stock-day fallback) also have no
  // publish-window awareness — they can return partial cached/official rows
  // without today's row and report success. Apply the same skip when
  // endDate is in the publish-uncertainty window so the route falls through
  // to the upstream FinMind fetch.
  if (priceCacheOk && !isInPublishWindow) {
    const cacheRows = await readPriceCacheRows(code, { startDate, endDate })
    if (
      isCachedRangeComplete(dataset, cacheRows, {
        startDate,
        endDate: effectiveEndDate,
        now: nowDate,
      })
    ) {
      return res.status(200).json(
        buildPriceCachePayload({
          dataset,
          code,
          startDate,
          endDate,
          rows: cacheRows,
        })
      )
    }
    const officialRows = await fetchOfficialStockDayPriceRows(code, {
      startDate,
      endDate,
      market: priceFallbackMarket,
    })
    if (
      isCachedRangeComplete(dataset, officialRows.rows, {
        startDate,
        endDate: effectiveEndDate,
        now: nowDate,
      })
    ) {
      return res.status(200).json(
        buildPriceCachePayload({
          dataset,
          code,
          startDate,
          endDate,
          rows: officialRows.rows,
          source: officialRows.source,
          priceShape: officialRows.priceShape,
        })
      )
    }
  }

  try {
    let data = []
    let source = 'finmind'
    let provenance = null
    let rangeMetadata = {}
    let dayCacheWriteData = null

    if (dataset === 'shareholding') {
      const result = await fetchShareholding(code, {
        nowDate,
        isInPublishWindow,
        cachedRows: cachedShareholdingRows,
        requestedDates: shareholdingRequestedDates,
        startDate,
        endDate,
        market,
        // Wave 6.4c (Codex 2026-05-18): pass handler-start todayTpe so the
        // open-ended-range fill uses the same Asia/Taipei snapshot as the
        // cache/publish-window gates. Same pattern as fetchOfficialFirstDataset.
        todayTpe,
      })
      data = result.data
      dayCacheWriteData = result.cacheWriteRows || null
      if (result.rangeCoverage) {
        rangeMetadata = { errors: result.errors, rangeCoverage: result.rangeCoverage }
        if (result.degradedMeta) {
          rangeMetadata.degraded = true
          rangeMetadata.degradedMeta = result.degradedMeta
        }
      }
      source = result.source
      provenance = result.provenance || null
    } else if (getOfficialFirstFetcher(dataset)) {
      const result = await fetchOfficialFirstDataset(dataset, code, {
        startDate,
        endDate,
        market,
        daysRequested,
        // R2 P3 (Codex 2026-05-18): pass handler-start todayTpe so the
        // open-ended-range fill uses the same Asia/Taipei snapshot as the
        // publish-window/cache gates. Avoids midnight TPE drift where the
        // gates and the official adapter could end up on different days.
        todayTpe,
      })
      data = result.data
      source = result.source
      provenance = result.provenance || null
      if (result.rangeCoverage) {
        rangeMetadata = { errors: result.errors, rangeCoverage: result.rangeCoverage }
      }
    } else {
      const rows = await queryFinMindDatasetWithRetry(dataset, {
        code,
        startDate,
        endDate,
      })
      let revenueRows = []
      if (dataset === 'financials') {
        revenueRows = await queryFinMindDatasetWithRetry('revenue', {
          code,
          startDate,
          endDate,
        })
      }
      data = carryFinMindEmptyEvidence(rows, transform(rows, { revenueRows }))
    }
    const fetchedAt = new Date().toISOString()

    const payload = {
      success: true,
      dataset,
      code,
      startDate,
      endDate: endDate || null,
      count: data.length,
      data,
      ...rangeMetadata,
      source,
      fetchedAt,
      provenance: provenance || buildApiSourceProvenance({ source, fetchedAt }),
    }
    const absence = readFinMindEmptyEvidence(data)
    if (absence) payload.absence = absence
    // Wave 6.4a R5/R6 (Codex 2026-05-18): same-version writer race. If
    // upstream returns partial rows for a range ending today TPE (today's
    // TWSE row not yet published), writing the legacy exact-range cache locks
    // in that partial state. Next `cache_ok=1` request reads it back as
    // `cache-ok-server` and never refreshes. Skip the legacy cache write for
    // any range in the publish-uncertainty window. Reuses the handler-start
    // `isInPublishWindow` so all four publish-window decisions in this
    // handler use the same `todayTpe` snapshot (no midnight TPE drift).
    if (!isInPublishWindow) {
      await writeServerCachePayload({ dataset, code, startDate, endDate, payload })
    }
    // Wave 6.2.1: also write per-day files for eligible datasets so future
    // requests with narrower or shifted date ranges can be served from the
    // stitched day-cache rather than re-fetching upstream.
    if (
      isDayCacheEligibleDataset(dataset) &&
      startDate &&
      effectiveEndDate &&
      Array.isArray(data) &&
      data.length > 0
    ) {
      // Use effectiveEndDate (= endDate || todayTpe for eligible datasets), NOT the raw `endDate`,
      // so the write path is symmetric with the READ gate (dayCacheEndDate = endDate || effectiveEndDate,
      // line ~1446) and the upstream fetch (queryRange.endDate = todayTpe). Previously the raw empty
      // `endDate` from a `days=N&cache_ok=1` request (no end_date) made this gate falsy → rows were
      // fetched from FinMind but ZERO day-cache files were written, so every repeat re-hit upstream
      // (quota waste) and the warmer/stitcher stayed empty. skipTodayRowWrite below still prevents
      // persisting today's preliminary row during the publish window, so only trustworthy past rows land.
      const writeResult = await writeDayCacheRange(FINMIND_PRICE_CACHE_DIR, dataset, code, {
        startDate,
        endDate: effectiveEndDate,
        // Reused rows keep their original TTL; only newly fetched positives
        // may be refreshed on disk. Unknown gaps never create markers.
        rows: dayCacheWriteData || data,
        ...(dataset === 'margin' && rangeMetadata.rangeCoverage
          ? { officialDiagnostics: [{ fetchedAt, ...rangeMetadata }] }
          : {}),
        now: nowDate,
        // R8 (Codex 2026-05-18): when we're inside the publish-uncertainty
        // window for this dataset/today, don't persist today's (possibly
        // preliminary) row to day-cache. Past days still get written so a
        // historical-only `cache_ok=1` request can hit them. Reader pairs
        // with this by treating missing today as a refresh trigger.
        skipTodayRowWrite: isInPublishWindow,
      }).catch((err) => {
        // Whole-function failure (e.g. mkdir denied). Per-file failures are
        // returned in the result, not thrown.

        console.warn('[api/finmind] day-cache write rejected', {
          dataset,
          code,
          startDate,
          endDate: effectiveEndDate,
          error: String(err?.message || err || ''),
        })
        return null
      })
      if (writeResult && Array.isArray(writeResult.failures) && writeResult.failures.length > 0) {
        console.warn('[api/finmind] day-cache partial write failures', {
          dataset,
          code,
          startDate,
          endDate: effectiveEndDate,
          failureCount: writeResult.failures.length,
          sample: writeResult.failures.slice(0, 3),
        })
      }
    }
    return res.status(200).json(payload)
  } catch (error) {
    // Wave 6.4a R7 (Codex 2026-05-18): the degraded catch fallback for
    // `dataset === 'price'` also has its own `price-${code}.json` + official
    // stock-day paths. They serve historical rows when upstream FinMind
    // fails (quota / 5xx). Apply the same publish-window invariant: when
    // the request ends today/future, even an upstream failure should not
    // serve a potentially-stale today via cache. Fall through to the
    // market-only degraded response below.
    if (dataset === 'price' && !isInPublishWindow) {
      const cacheRows = await readPriceCacheRows(code, { startDate, endDate })
      if (cacheRows.length > 0) {
        return res.status(200).json(
          buildPriceCachePayload({
            dataset,
            code,
            startDate,
            endDate,
            rows: cacheRows,
            degraded: true,
            liveError: error,
          })
        )
      }
      const officialRows = await fetchOfficialStockDayPriceRows(code, {
        startDate,
        endDate,
        market: priceFallbackMarket,
      })
      if (officialRows.rows.length > 0) {
        return res.status(200).json(
          buildPriceCachePayload({
            dataset,
            code,
            startDate,
            endDate,
            rows: officialRows.rows,
            degraded: true,
            source: officialRows.source,
            priceShape: officialRows.priceShape,
            liveError: error,
          })
        )
      }
    }

    // PD-8: during FinMind's Sunday window the last-good per-day rows already stored for this range are served
    // as a degraded, labelled response (each row keeps its own date; `missingDays` says what is absent), so
    // an existing page keeps its data instead of an empty list. No rows → the typed degraded payload below.
    if (isFinMindMaintenanceError(error) && isDayCacheEligibleDataset(dataset) && startDate) {
      const lastGood = await readDayCacheRange(FINMIND_PRICE_CACHE_DIR, dataset, code, {
        startDate,
        endDate: endDate || effectiveEndDate,
        now: nowDate,
      }).catch(() => null)
      if (Array.isArray(lastGood?.rows) && lastGood.rows.length > 0) {
        const hit = buildDayCacheHitPayload({
          dataset,
          code,
          startDate,
          endDate: endDate || effectiveEndDate,
          dayCacheResult: lastGood,
        })
        return res.status(200).json({
          ...hit,
          degraded: true,
          source: 'day-cache-maintenance',
          provenance: buildApiSourceProvenance({
            source: 'finmind',
            fetchedAt: hit.fetchedAt,
            degraded: true,
            reason: FINMIND_MAINTENANCE_REASON,
          }),
          degradedMeta: {
            reason: FINMIND_MAINTENANCE_REASON,
            liveError: FINMIND_MAINTENANCE_LABEL,
            maintenance: true,
            resumeAt: error.resumeAt || null,
            recoveredFromCache: true,
            cachedAt: hit.fetchedAt,
            attempts: error.finmindAttempts || 1,
          },
        })
      }
    }

    if (isFinMindContractError(error)) {
      return res.status(500).json({
        error: publicFinMindError(error),
        source: 'finmind',
        ...(error.officialRangeMetadata || {}),
      })
    }

    const degradedReason = classifyFinMindDegradedReason(error)
    if (degradedReason) {
      return res.status(200).json({
        ...buildDegradedPayload({
          dataset,
          code,
          startDate,
          endDate,
          reason: degradedReason,
          error,
          fetchedAt: nowDate.toISOString(),
        }),
        ...(error.officialRangeMetadata || {}),
      })
    }
    return res.status(500).json({
      error: publicFinMindError(error),
      source: 'finmind',
      ...(error.officialRangeMetadata || {}),
    })
  }
}

function defaultStartDate(days = 90) {
  // Audit Phase 1 R1 (Codex B1) — anchor the window subtraction to the
  // Taipei calendar date, not local-host UTC slicing.
  const today = formatTaipeiYmd()
  const [year, month, day] = today.split('-').map(Number)
  const d = new Date(Date.UTC(year, month - 1, day))
  d.setUTCDate(d.getUTCDate() - Number(days || 90))
  return d.toISOString().slice(0, 10)
}

function readQueryValue(value) {
  return Array.isArray(value) ? value[0] : value
}

function resolveRequestedWindowDays({ days, windowDays, defaultDays = 365 } = {}) {
  const explicitDays = Number(readQueryValue(days))
  if (Number.isFinite(explicitDays) && explicitDays > 0) return explicitDays

  const explicitWindowDays = Number(readQueryValue(windowDays))
  if (Number.isFinite(explicitWindowDays) && explicitWindowDays > 0) return explicitWindowDays

  return defaultDays
}

// Join the whole public shareholding query, including its cache read/write.
// A follower can otherwise finish its disk scan after the leader's daily
// reads have settled and re-probe them; two writers can also share a temp path.
const pendingShareholdingRequests = new Map()
export async function coalesceShareholdingRequest(req, res) {
  if (req.method !== 'GET' || req.query?.dataset !== 'shareholding') return handler(req, res)
  const key = JSON.stringify([
    getShareholdingSource(),
    Object.entries(req.query).sort(([a], [b]) => a.localeCompare(b)),
  ])
  let pending = pendingShareholdingRequests.get(key)
  if (!pending) {
    const captured = {
      statusCode: 200,
      headers: new Map(),
      payload: null,
      setHeader(name, value) {
        this.headers.set(name, value)
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return payload
      },
    }
    pending = Promise.resolve()
      .then(() => handler(req, captured))
      .then(() => captured)
      .finally(() => pendingShareholdingRequests.delete(key))
    pendingShareholdingRequests.set(key, pending)
  }
  const captured = await pending
  for (const [name, value] of captured.headers) res.setHeader(name, value)
  return res.status(captured.statusCode).json(captured.payload)
}

export default withApiAuth(coalesceShareholdingRequest)
