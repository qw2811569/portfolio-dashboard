// @ts-check

import { fetchFinMindDataset } from './finmindClient.js'
import { API_ENDPOINTS } from '../apiEndpoints.js'
import { toNullableNumber } from '../numericUtils.js'
import { createAdapterResult } from './sourceAdapter.js'

function resolveInternalApiOrigin(origin = '') {
  const explicit = String(origin || '').trim()
  if (explicit) return explicit
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return String(process.env.INTERNAL_API_ORIGIN || '').trim() || 'http://127.0.0.1:3002'
}

function toPeriod(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}`
}

function addMonths(year, month, delta) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1 + delta, 1))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
}

function firstDay(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}-01`
}

function fifteenthDay(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}-15`
}

function readField(row, keys = []) {
  for (const key of keys) {
    if (row?.[key] != null) return row[key]
  }
  return null
}

function normalizeFinMindRevenueRow(row, { year, month }) {
  const rowYear = toNullableNumber(readField(row, ['revenue_year', 'revenueYear', 'RevenueYear']))
  const rowMonth = toNullableNumber(
    readField(row, ['revenue_month', 'revenueMonth', 'RevenueMonth'])
  )
  const requestedYear = toNullableNumber(year)
  const requestedMonth = toNullableNumber(month)
  if (
    rowYear == null ||
    rowMonth == null ||
    requestedYear == null ||
    requestedMonth == null ||
    rowYear !== requestedYear ||
    rowMonth !== requestedMonth
  ) {
    return null
  }

  const revenue = toNullableNumber(readField(row, ['revenue', 'Revenue']))
  const revenueYoY = toNullableNumber(
    readField(row, ['revenue_year_growth_rate', 'revenueYoY', 'RevenueYoY', 'revenue_yoy', 'YoY'])
  )
  const revenueMoM = toNullableNumber(
    readField(row, ['revenue_month_growth_rate', 'revenueMoM', 'RevenueMoM', 'revenue_mom', 'MoM'])
  )
  if (revenue == null) return null

  return {
    value: revenue,
    revenue,
    revenueYoY,
    revenueMoM,
    period: toPeriod(year, month),
    announcedAt: String(readField(row, ['date', 'Date', 'create_time', 'CreateTime']) || '').trim(),
  }
}

function buildFinMindRevenueUrl(code, year, month, { origin = '' } = {}) {
  const publishMonth = addMonths(year, month, 1)
  const url = new URL(API_ENDPOINTS.FINMIND, resolveInternalApiOrigin(origin))
  url.searchParams.set('dataset', 'revenue')
  url.searchParams.set('code', String(code || '').trim())
  url.searchParams.set('start_date', firstDay(year, month))
  url.searchParams.set('end_date', fifteenthDay(publishMonth.year, publishMonth.month))
  return url
}

export async function fetchFinMindRevenueRow(
  code,
  year,
  month,
  { fetchImpl = null, origin = '' } = {}
) {
  let rows = []
  const routeFetch =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : origin && typeof fetch === 'function'
        ? fetch
        : null
  if (typeof routeFetch === 'function') {
    const response = await routeFetch(buildFinMindRevenueUrl(code, year, month, { origin }), {
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`FinMind revenue failed (${response.status})`)

    const payload = await response.json()
    rows = Array.isArray(payload?.data) ? payload.data : []
  } else {
    rows = await fetchFinMindDataset('revenue', code, { months: 14 })
  }
  const fetchedAt = new Date().toISOString()
  const value = rows.map((row) => normalizeFinMindRevenueRow(row, { year, month })).find(Boolean)

  if (!value) {
    return {
      ...createAdapterResult([], {
        source: 'finmind',
        missingFields: ['revenue'],
      }),
      value: null,
      fetchedAt,
      freshness: 'unpublished',
      reason: 'lagging-primary',
      period: toPeriod(year, month),
    }
  }

  const normalizedValue = {
    ...value,
    source: 'finmind',
    fetchedAt,
    freshness: 'fresh',
  }
  const missingFields = ['revenueYoY', 'revenueMoM'].filter(
    (field) => normalizedValue[field] == null
  )
  return {
    ...createAdapterResult([normalizedValue], {
      source: 'finmind',
      isPartial: missingFields.length > 0,
      missingFields,
    }),
    value: normalizedValue,
    fetchedAt,
    freshness: 'fresh',
    reason: null,
    period: value.period,
  }
}
