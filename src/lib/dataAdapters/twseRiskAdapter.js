// @ts-check
import { API_ENDPOINTS, buildApiUrl } from '../apiEndpoints.js'
import {
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
} from './sourceAdapter.js'
import {
  fetchJsonWithTimeout,
  formatTaipeiToday,
  normalizeOfficialDate,
  normalizeStockCode,
  sanitizeText,
  withOfficialProvenance,
} from './twseOfficialUtils.js'

export const RISK_TYPES = Object.freeze(['warning', 'disposition', 'measures'])

const TWSE_RISK_ENDPOINTS = Object.freeze({
  warning: 'https://openapi.twse.com.tw/v1/announcement/notice',
  disposition: 'https://openapi.twse.com.tw/v1/announcement/punish',
  measures: 'https://openapi.twse.com.tw/v1/announcement/measures',
})

const TPEX_RISK_ENDPOINTS = Object.freeze({
  warning: 'https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information',
  disposition: 'https://www.tpex.org.tw/openapi/v1/tpex_disposal_information',
  measures: 'https://www.tpex.org.tw/openapi/v1/tpex_cmode',
})

/**
 * B-032 (full-sweep 2026-05-25): the adapter is shared between the
 * browser (`finmindClient.js`) and Vercel serverless functions
 * (`api/finmind.js`). Browser fetches against TWSE / TPEx upstream
 * hit CORS, so the browser transport routes through the local
 * `/api/twse-announcement` proxy that mirrors the upstream JSON
 * payload. Server-side keeps direct via explicit `transport:'direct'`.
 *
 * Resolution rule:
 *   1. If caller passes `transport: 'direct'` → upstream URL (server path).
 *   2. If caller passes `transport: 'browser'` → proxy URL.
 *   3. Otherwise, auto-detect: `typeof window !== 'undefined'` → proxy,
 *      else direct.
 *
 * Parsers / filtering / provenance / market branching are unchanged —
 * this is a transport wrap, not a behavior change.
 *
 * @param {'twse' | 'tpex'} source
 * @param {'warning' | 'disposition' | 'measures'} type
 * @param {'browser' | 'direct'} [transport]
 */
function resolveRiskEndpoint(source, type, transport) {
  const resolved = transport || (typeof window !== 'undefined' ? 'browser' : 'direct')
  if (resolved === 'browser') {
    return buildApiUrl(API_ENDPOINTS.TWSE_ANNOUNCEMENT, { source, type })
  }
  const map = source === 'twse' ? TWSE_RISK_ENDPOINTS : TPEX_RISK_ENDPOINTS
  return map[type] || null
}

const TYPE_ORDER = Object.freeze({
  disposition: 0,
  warning: 1,
  measures: 2,
})

function normalizeMarket(value = '') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function isSupportedRiskCode(code = '') {
  return /^[0-9A-Z]{4,8}$/i.test(normalizeStockCode(code))
}

function pickText(row = {}, keys = []) {
  for (const key of keys) {
    const value = sanitizeText(row?.[key])
    if (value) return value
  }
  return ''
}

function compactReason(parts = []) {
  return parts
    .map((part) => sanitizeText(part))
    .filter(Boolean)
    .join(' · ')
}

function getRiskDateMs(value = '') {
  const date = normalizeOfficialDate(value)
  if (!date) return null
  const [year, month, day] = date.split('-').map((part) => Number(part))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  return Date.UTC(year, month - 1, day)
}

function formatOfficialRiskToday(date = new Date()) {
  const target = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(
    target.getUTCDate()
  ).padStart(2, '0')}`
}

function normalizeToday(options = {}) {
  return normalizeOfficialDate(options?.today) || formatTaipeiToday()
}

function normalizeWarningToday(options = {}) {
  // Warning announcement keys roll with the official feed's UTC day. Use the
  // same day boundary only for warning activity so Taipei 00:00-07:59 does
  // not expire the prior UTC day's still-current notice. Explicit `today`
  // remains authoritative for deterministic callers and tests.
  return normalizeOfficialDate(options?.today) || formatOfficialRiskToday()
}

export function computeRiskDaysRemaining(endDate = '', today = formatTaipeiToday()) {
  const endMs = getRiskDateMs(endDate)
  const todayMs = getRiskDateMs(today)
  if (endMs == null || todayMs == null) return null
  return Math.max(0, Math.floor((endMs - todayMs) / 86400000))
}

function isActiveRisk(row = {}, today = formatTaipeiToday(), warningToday = today) {
  const startDate = normalizeOfficialDate(row.startDate)
  const endDate = normalizeOfficialDate(row.endDate)
  const comparisonToday = row.type === 'warning' ? warningToday : today
  if (startDate && startDate > comparisonToday) return false
  if (endDate && endDate < comparisonToday) return false
  return Boolean(row.code && row.type && (startDate || endDate || row.reason))
}

function parseRiskPeriod(value = '') {
  const raw = sanitizeText(value)
  if (!raw) return { startDate: null, endDate: null }
  const compact = raw.replace(/\s+/g, '')
  const match = compact.match(
    /(\d{2,4}[./-]?\d{1,2}[./-]?\d{1,2})\s*(?:~|～|至)\s*(\d{2,4}[./-]?\d{1,2}[./-]?\d{1,2})/
  )
  if (!match) {
    const single = normalizeOfficialDate(compact)
    return { startDate: single, endDate: null }
  }
  return {
    startDate: normalizeOfficialDate(match[1]),
    endDate: normalizeOfficialDate(match[2]),
  }
}

function normalizeRiskRowBase(row = {}, type, source, fallbackReason = '') {
  const code = normalizeStockCode(
    pickText(row, ['Code', 'SecuritiesCompanyCode', 'code', 'stock_id', '證券代號'])
  )
  if (!code) return null

  const name = pickText(row, ['Name', 'CompanyName', 'name', 'stock_name', '證券名稱']) || code
  const date = normalizeOfficialDate(pickText(row, ['Date', 'date', '公布日期', '資料日期']))
  const reason = fallbackReason || pickText(row, ['Reason', 'reason', 'Detail', 'detail'])

  return {
    code,
    name,
    type,
    startDate: date || '',
    endDate: null,
    reason: reason || `${source.toUpperCase()} ${type}`,
    daysRemaining: null,
  }
}

function normalizeWarningRow(row = {}, source) {
  const base = normalizeRiskRowBase(row, 'warning', source)
  if (!base) return null
  const reason = compactReason([
    pickText(row, [
      'TradingInfoForAttention',
      'TradingInformation',
      'AttentionInformation',
      '公布注意交易資訊',
    ]),
    pickText(row, ['NumberOfAnnouncement', 'NumberOfAnnouncements'])
      ? `累計 ${pickText(row, ['NumberOfAnnouncement', 'NumberOfAnnouncements'])} 次`
      : '',
  ])

  return {
    ...base,
    // Warning feeds are daily announcements, not open-ended intervals. A
    // notice is active on its announcement date only; subsequent days must
    // come from a newly published official row.
    endDate: base.startDate || null,
    reason: reason || base.reason,
  }
}

function normalizeDispositionRow(row = {}, source) {
  const base = normalizeRiskRowBase(row, 'disposition', source)
  if (!base) return null
  const period = parseRiskPeriod(
    pickText(row, ['DispositionPeriod', 'DispositionDuration', '處置起迄時間'])
  )
  const reason = compactReason([
    pickText(row, ['ReasonsOfDisposition', 'DispositionReasons', '處置條件']),
    pickText(row, ['DispositionMeasures', 'DisposalCondition', '處置措施']),
    pickText(row, ['Detail', 'detail', '處置內容']),
  ])

  return {
    ...base,
    startDate: period.startDate || base.startDate,
    endDate: period.endDate,
    reason: reason || base.reason,
  }
}

function normalizeMeasuresReason(row = {}) {
  const parts = []
  const altered = pickText(row, ['AlteredTrading', '變更交易'])
  const periodic = pickText(row, ['PeriodicTrading', '分盤交易'])
  const managed = pickText(row, ['ManagedStock', '屬管理股票'])
  const frequency = pickText(row, ['MatchingFrequency', '分盤或管理股票撮合循環時間(分鐘)'])
  const suspended = pickText(row, ['SuspensionOfTrading', '停止交易'])
  const detail = pickText(row, [
    'TradingMethod',
    'TradingMeasures',
    'Measures',
    'Reason',
    'Detail',
    'reason',
    'detail',
  ])

  if (altered) parts.push('變更交易')
  if (periodic) parts.push(frequency ? `分盤交易 ${frequency} 分鐘` : '分盤交易')
  if (managed) parts.push('管理股票')
  if (suspended) parts.push('停止交易')
  if (detail) parts.push(detail)
  return compactReason(parts)
}

function normalizeMeasuresRow(row = {}, source) {
  const base = normalizeRiskRowBase(row, 'measures', source)
  if (!base) return null
  const period = parseRiskPeriod(
    pickText(row, ['MeasurePeriod', 'MeasuresPeriod', 'Period', '處置起迄時間'])
  )
  const reason = normalizeMeasuresReason(row)
  if (!reason && source === 'tpex') return null

  return {
    ...base,
    startDate: period.startDate || base.startDate,
    endDate: period.endDate,
    reason: reason || base.reason,
  }
}

function normalizeRiskRow(row = {}, type, source) {
  if (type === 'warning') return normalizeWarningRow(row, source)
  if (type === 'disposition') return normalizeDispositionRow(row, source)
  if (type === 'measures') return normalizeMeasuresRow(row, source)
  return null
}

function normalizePayloadRows(payload) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.tables?.[0]?.data)) return payload.tables[0].data
  return []
}

async function fetchRiskEndpoint({ url, type, source, stockCode, options = {} }) {
  const payload = await fetchJsonWithTimeout(url, {
    ...options,
    label: source === 'twse' ? 'TWSE risk' : 'TPEx risk',
  })
  if (payload == null) {
    const error = new Error('parse-failed')
    error.reason = 'parse-failed'
    throw error
  }
  // SWEEP-7 (#9): a degraded-200 (the proxy returns {data:[], degraded:true} on an upstream
  // failure) must NOT be swallowed as an authoritative-empty 'live' result. Throw so
  // fetchMarketRisk's firstError branch stamps an honest freshness:'fallback' + fallbackReason
  // instead of masking the outage as "no risk rows today".
  if (payload?.degraded === true) {
    const error = new Error(payload?.reason || 'upstream-degraded')
    error.reason = payload?.reason || 'upstream-fetch-failed'
    throw error
  }
  const rows = normalizePayloadRows(payload)
  return rows
    .map((row) => normalizeRiskRow(row, type, source))
    .filter(Boolean)
    .filter((row) => normalizeStockCode(row.code) === stockCode)
}

function finalizeRiskRows(rows = [], source, options = {}) {
  const today = normalizeToday(options)
  const warningToday = normalizeWarningToday(options)
  const activeRows = rows
    .map((row) => ({
      ...row,
      startDate: normalizeOfficialDate(row.startDate) || '',
      endDate: normalizeOfficialDate(row.endDate),
      daysRemaining: computeRiskDaysRemaining(row.endDate, today),
    }))
    .filter((row) => isActiveRisk(row, today, warningToday))
    .sort((left, right) => {
      const typeDiff = (TYPE_ORDER[left.type] ?? 9) - (TYPE_ORDER[right.type] ?? 9)
      if (typeDiff !== 0) return typeDiff
      return String(right.startDate || '').localeCompare(String(left.startDate || ''))
    })

  return withOfficialProvenance(activeRows, source, options)
}

async function fetchMarketRisk(stockCode, source, options = {}) {
  const transport = options?.transport
  const settled = await Promise.allSettled(
    RISK_TYPES.map((type) =>
      fetchRiskEndpoint({
        url: resolveRiskEndpoint(source, type, transport),
        type,
        source,
        stockCode,
        options,
      })
    )
  )
  const rows = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  const firstError = settled.find((result) => result.status === 'rejected')?.reason || null

  return finalizeRiskRows(rows, source, {
    ...options,
    freshness: rows.length === 0 && firstError ? 'fallback' : 'live',
    fallbackReason: rows.length === 0 && firstError ? normalizeFallbackReason(firstError) : null,
  })
}

function mergeRiskRows(groups = [], options = {}) {
  const rows = groups.flatMap((group) => (Array.isArray(group) ? group : []))
  const seen = new Set()
  const deduped = rows.filter((row) => {
    const key = [row.code, row.type, row.startDate, row.endDate, row.reason].join('|')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const sourceGroup = groups.find((group) => Array.isArray(group) && group.length > 0)
  const source = sourceGroup?.provenance?.source || 'fallback'
  const fallbackGroup = groups.find((group) => group?.provenance?.freshness === 'fallback')

  return finalizeRiskRows(deduped, source, {
    ...options,
    freshness: deduped.length > 0 ? 'live' : fallbackGroup ? 'fallback' : 'live',
    fallbackReason: fallbackGroup?.provenance?.fallbackReason || null,
  })
}

export async function fetchRiskFromOfficial(stockCode, options = {}) {
  const code = normalizeStockCode(stockCode)
  if (!isSupportedRiskCode(code)) {
    return withOfficialProvenance([], 'fallback', {
      freshness: 'fallback',
      fallbackReason: 'parse-failed',
    })
  }

  const market = normalizeMarket(options?.market)
  if (market === 'listed') return fetchMarketRisk(code, 'twse', options)
  if (market === 'otc') return fetchMarketRisk(code, 'tpex', options)

  const [listedRows, otcRows] = await Promise.all([
    fetchMarketRisk(code, 'twse', options),
    fetchMarketRisk(code, 'tpex', options),
  ])
  return mergeRiskRows([listedRows, otcRows], options)
}

export async function fetchRiskFromOfficialSourceResult(stockCode, options = {}) {
  try {
    const rows = await fetchRiskFromOfficial(stockCode, options)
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

function getQueryCode(query) {
  return typeof query === 'string' ? query : query?.stockCode || query?.code
}

function canFetchOfficialRisk(query) {
  return isSupportedRiskCode(getQueryCode(query))
}

export const twseRiskSourceAdapter = createStockDataSource({
  name: 'twse:risk',
  source: 'twse',
  canSatisfy: canFetchOfficialRisk,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchRiskFromOfficial(code, { ...options, market: 'listed' })
  },
})

export const tpexRiskSourceAdapter = createStockDataSource({
  name: 'tpex:risk',
  source: 'tpex',
  canSatisfy: canFetchOfficialRisk,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchRiskFromOfficial(code, { ...options, market: 'otc' })
  },
})
