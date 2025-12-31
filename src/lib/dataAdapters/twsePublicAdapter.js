/**
 * TWSE Public Data Adapter — wraps free TWSE/MOPS API proxies
 * into the unified data adapter interface.
 *
 * Data sources:
 *   /api/twse         — 即時股價 (mis.twse.com.tw)
 *   /api/twse-institutional — 三大法人買賣超 (T86)
 *   /api/mops-revenue  — 月營收 (mops.twse.com.tw)
 *   /api/mops-announcements — 重大訊息
 */
import { API_ENDPOINTS } from '../apiEndpoints.js'
import { createEmptyCompanyData } from './types.js'

function resolveInternalApiOrigin(origin = '') {
  const explicit = String(origin || '').trim()
  if (explicit) return explicit
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return String(process.env.INTERNAL_API_ORIGIN || '').trim() || 'http://127.0.0.1:3002'
}

/**
 * Fetch real-time quotes for one or more stock codes.
 * @param {string[]} codes — e.g. ['2330', '2454']
 * @returns {Promise<Record<string, {price:number, change:number|null, changePct:number|null, volume:number}>>}
 */
export async function fetchQuotes(codes) {
  if (!Array.isArray(codes) || codes.length === 0) return {}

  const exCh = codes.flatMap((code) => [`tse_${code}.tw`, `otc_${code}.tw`]).join('|')
  const res = await fetch(`${API_ENDPOINTS.TWSE}?ex_ch=${encodeURIComponent(exCh)}`)
  if (!res.ok) throw new Error(`TWSE quotes failed: ${res.status}`)

  const data = await res.json()
  const items = data?.msgArray || []
  /** @type {Record<string, { price: number, change: number | null, changePct: number | null, volume: number }>} */
  const result = {}

  for (const item of items) {
    const code = item.c
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const price = parseFloat(item.z) || parseFloat(item.y) || 0
    // Skip price-less rows + first valid-price writer wins (Qwen P2). Querying both tse_ and otc_
    // per code means each OTC code also gets an empty tse_ row (z/y:'-') and vice-versa; without
    // this guard that price-less row could overwrite the real cross-exchange quote depending on
    // msgArray order. Mirrors extractQuotesFromTwsePayload's `!price || quotes[code]` skip.
    if (!price || result[code]) continue
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const yesterday = parseFloat(item.y) || 0
    const hasSessionTradePrice = [item.z, item.h, item.o].some((raw) => {
      const value = Number.parseFloat(String(raw ?? ''))
      return Number.isFinite(value) && value > 0
    })
    // A y-only halted/no-trade row has a valid reference price but no observable daily movement.
    // Keep both change fields null; only a genuine 0/0 from a traded row means flat.
    const hasDailyDelta = yesterday > 0 && hasSessionTradePrice
    const change = hasDailyDelta ? price - yesterday : null
    const changePct = hasDailyDelta ? (change / yesterday) * 100 : null
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const volume = parseInt(item.v, 10) || 0

    result[code] = { price, change, changePct, volume }
  }

  return result
}

/**
 * Fetch institutional trading data for a given date.
 * @param {string} date — YYYYMMDD format
 * @returns {Promise<Record<string, {foreign:number, investment:number, dealer:number, total:number}>>}
 */
export async function fetchInstitutional(date) {
  const res = await fetch(`${API_ENDPOINTS.TWSE_INSTITUTIONAL}?date=${date}`)
  if (!res.ok) throw new Error(`TWSE institutional failed: ${res.status}`)

  const data = await res.json()
  const rows = data?.data || []
  /** @type {Record<string, { foreign: number, investment: number, dealer: number, total: number }>} */
  const result = {}

  for (const row of rows) {
    const code = String(row.code || '').trim()
    if (!code) continue
    result[code] = {
      foreign: row.foreign ?? 0,
      investment: row.investment ?? 0,
      dealer: row.dealer ?? 0,
      total: row.total ?? 0,
    }
  }

  return result
}

/**
 * Fetch monthly revenue for a stock.
 * @param {string} stockId — e.g. '2330'
 * @param {number} year — e.g. 2026
 * @param {number} month — e.g. 3
 * @returns {Promise<{value:number|null, revenue:number|null, revenueYoY:number|null, revenueMoM:number|null, period:string, revenueMonth:string, fetchedAt:string|null, freshness:'fresh'|'cached'|'stale'|'fallback'|'unpublished', source?:string|null, provenance?:any, reason?:string|null}>}
 */
export async function fetchMonthlyRevenue(
  stockId,
  year,
  month,
  { origin = '', fetchImpl = fetch } = {}
) {
  const period = `${year}-${String(month).padStart(2, '0')}`
  const revenueMonth = `${year}/${String(month).padStart(2, '0')}`
  const url = new URL(API_ENDPOINTS.MOPS_REVENUE, resolveInternalApiOrigin(origin))
  url.searchParams.set('stockId', String(stockId))
  url.searchParams.set('year', String(year))
  url.searchParams.set('month', String(month))
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`MOPS revenue failed: ${res.status}`)

  const data = await res.json()
  if (!data || data.error) {
    throw new Error(String(data?.error || 'MOPS revenue parse failed'))
  }

  // SWEEP-40: prefer the authoritative provenance.freshness and recognise 'fallback'
  // so a degraded FinMind fallback isn't folded into 'fresh' here.
  const rawFreshness = String(
    data.provenance?.freshness || data.freshness || data.value?.freshness || ''
  ).trim()
  const freshness =
    rawFreshness === 'cached'
      ? 'cached'
      : rawFreshness === 'stale'
        ? 'stale'
        : rawFreshness === 'fallback'
          ? 'fallback'
          : rawFreshness === 'unpublished' || data.value === null || data.available === false
            ? 'unpublished'
            : 'fresh'
  // SWEEP-40: carry the value's source (endpoint drops it otherwise → downstream
  // defaults a FinMind fallback to 'mops'). Normalize case — value/provenance source
  // are already the lowercase canonical names, but the endpoint's top-level `source`
  // is 'MOPS'/'FinMind fallback'; downstream source names are lowercase.
  const source =
    String(data.value?.source || data.provenance?.source || data.source || '')
      .trim()
      .toLowerCase() || null
  const revenue = data.value?.revenue ?? data.revenue ?? null
  const revenueYoY = data.value?.revenueYoY ?? data.revenueYoY ?? data.yoy ?? null
  const revenueMoM = data.value?.revenueMoM ?? data.revenueMoM ?? data.mom ?? null
  const normalizedPeriod = String(
    data.value?.period || data.period || data.revenuePeriod || data.revenueMonth || period
  )
    .replace(/\//g, '-')
    .trim()

  if (freshness === 'unpublished' || revenue == null) {
    return {
      value: null,
      revenue: null,
      revenueYoY: null,
      revenueMoM: null,
      period: normalizedPeriod || period,
      revenueMonth,
      fetchedAt: data.fetchedAt || null,
      freshness: 'unpublished',
      source,
      reason: data.reason || 'unpublished',
    }
  }

  return {
    value: revenue,
    revenueMonth,
    period: normalizedPeriod || period,
    revenue,
    revenueYoY,
    revenueMoM,
    fetchedAt: data.fetchedAt || null,
    freshness,
    source,
    ...(data.provenance ? { provenance: data.provenance } : {}),
    reason:
      data.reason || (revenueYoY == null || revenueMoM == null ? 'insufficient-history' : null),
  }
}

/**
 * Fetch MOPS announcements (重大訊息).
 * @param {string} date — YYYY-MM-DD format
 * @returns {Promise<Array<{code:string, name:string, title:string, date:string, type:string}>>}
 */
export async function fetchAnnouncements(date) {
  const res = await fetch(`${API_ENDPOINTS.MOPS_ANNOUNCEMENTS}?date=${date}`)
  if (!res.ok) return []

  const data = await res.json()
  return Array.isArray(data?.announcements) ? data.announcements : []
}

/**
 * Build a CompanyData object from TWSE public sources.
 * Combines quote + revenue data into the unified shape.
 * @param {string} code
 * @returns {Promise<object>} CompanyData
 */
export async function fetchCompanyData(code) {
  const company = createEmptyCompanyData(code)
  company.source = 'twse-public'
  company.freshness = 'fresh'
  company.fetchedAt = new Date().toISOString()

  const now = new Date()
  const prevMonth = now.getMonth() === 0 ? 12 : now.getMonth()
  const prevYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()

  try {
    const revenue = await fetchMonthlyRevenue(code, prevYear, prevMonth)
    if (revenue) {
      company.revenueYoy = revenue.revenueYoY
    }
  } catch {
    // revenue fetch is best-effort
  }

  return company
}
