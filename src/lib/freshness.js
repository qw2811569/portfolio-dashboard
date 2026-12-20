// @ts-check

import {
  computeStaleness,
  daysSince,
  getTaipeiClock,
  normalizeTradingDayKey,
  parseFlexibleDate,
} from './datetime.js'
import { WEEKLY_MAX_SERVE_DAYS } from './freshnessLimits.js'
import { countTradingDaysBetween } from './market.js'

const DAILY_FRESH_TRADING_DAYS = 1
const DAILY_MAX_SERVE_TRADING_DAYS = 3
const WEEKLY_FRESH_DAYS = 7
const INTRADAY_FRESH_MINUTES = 15
const INTRADAY_MAX_SERVE_MINUTES = 60

function pad2(value) {
  return String(value).padStart(2, '0')
}

function normalizeAge(value) {
  if (value == null) return null
  return value < 0 ? 0 : value
}

function resolveNow(now) {
  const parsedNow = parseFlexibleDate(now)
  const clock = getTaipeiClock(parsedNow || undefined)
  const hour = clock.hour === 24 ? 0 : clock.hour
  const inferredNow =
    parseFlexibleDate(`${clock.marketDate}T${pad2(hour)}:${pad2(clock.minute)}:00+08:00`) ||
    parseFlexibleDate(clock.marketDate)

  return {
    clock,
    nowDate: parsedNow || inferredNow,
  }
}

function createResult(status, action, asOf, reason) {
  return { status, action, asOf, reason }
}

function normalizeAsOfDay(value) {
  if (value == null || value === '') return null
  const tradingDay = normalizeTradingDayKey(value)
  if (tradingDay) return tradingDay

  const parsed = parseFlexibleDate(value)
  return parsed ? getTaipeiClock(parsed).marketDate : null
}

function resolvePayloadAsOf(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  for (const key of ['date', 'asOf', 'generatedAt']) {
    const asOf = normalizeAsOfDay(payload[key])
    if (asOf) return asOf
  }
  return null
}

function resolvePayloadTimestamp(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  for (const key of ['generatedAt', 'asOf', 'date']) {
    const parsed = parseFlexibleDate(payload[key])
    if (parsed) return parsed
  }
  return null
}

export function tradingDaysSince(asOf, today) {
  return countTradingDaysBetween(asOf, today)
}

function resolveSidecarUpdatedDay(sidecar) {
  if (!sidecar || typeof sidecar !== 'object' || Array.isArray(sidecar)) return null
  return normalizeAsOfDay(sidecar.updatedAt)
}

function applyDailyStorageAge(result, sidecar, today) {
  if (result.action === 'reject') return result

  const updatedDay = resolveSidecarUpdatedDay(sidecar)
  if (!updatedDay) return result

  const storageAge = tradingDaysSince(updatedDay, today)
  if (storageAge == null) return result
  if (storageAge > DAILY_MAX_SERVE_TRADING_DAYS) {
    return createResult('missing', 'reject', result.asOf, 'storage-too-old')
  }
  if (result.status === 'fresh' && storageAge > DAILY_FRESH_TRADING_DAYS) {
    return createResult('stale', 'serve', result.asOf, 'storage-stale')
  }
  return result
}

function resolveDailyFreshness({ payload, sidecar, clock }) {
  if (payload == null) return createResult('missing', 'reject', null, 'payload-missing')

  const asOf = resolvePayloadAsOf(payload)
  if (!asOf) return createResult('missing', 'reject', null, 'as-of-missing')

  const age = tradingDaysSince(asOf, clock.marketDate)
  if (age == null) return createResult('missing', 'reject', asOf, 'as-of-missing')

  const base =
    age <= DAILY_FRESH_TRADING_DAYS
      ? createResult('fresh', 'serve', asOf, 'fresh')
      : age <= DAILY_MAX_SERVE_TRADING_DAYS
        ? createResult('stale', 'serve', asOf, 'business-stale')
        : createResult('missing', 'reject', asOf, 'business-too-old')

  return applyDailyStorageAge(base, sidecar, clock.marketDate)
}

function resolveWeeklyFreshness({ payload, sidecar, nowDate }) {
  if (payload == null) return createResult('missing', 'reject', null, 'payload-missing')

  const asOf = resolvePayloadAsOf(payload)
  if (!asOf) return createResult('missing', 'reject', null, 'as-of-missing')

  const businessAge = normalizeAge(daysSince(asOf, nowDate))
  if (businessAge == null) return createResult('missing', 'reject', asOf, 'as-of-missing')

  if (businessAge > WEEKLY_MAX_SERVE_DAYS) {
    return createResult('missing', 'reject', asOf, 'business-too-old')
  }

  const storageStatus = computeStaleness(sidecar?.updatedAt, WEEKLY_MAX_SERVE_DAYS, {
    now: nowDate,
  })
  const storageAge = normalizeAge(daysSince(sidecar?.updatedAt, nowDate))
  if (storageStatus === 'stale' && storageAge != null) {
    return createResult('missing', 'reject', asOf, 'storage-too-old')
  }

  const businessStale = businessAge > WEEKLY_FRESH_DAYS
  const storageStale = storageAge != null && storageAge > WEEKLY_FRESH_DAYS
  if (businessStale || storageStale) {
    return createResult('stale', 'serve', asOf, businessStale ? 'business-stale' : 'storage-stale')
  }

  return createResult('fresh', 'serve', asOf, 'fresh')
}

function resolveIntradayFreshness({ payload, sidecar, nowDate }) {
  if (payload == null) return createResult('missing', 'reject', null, 'payload-missing')

  const asOf = resolvePayloadAsOf(payload)
  const timestamp = resolvePayloadTimestamp(payload)
  if (!asOf || !timestamp) return createResult('missing', 'reject', asOf, 'as-of-missing')

  const ageMinutes = Math.max(0, Math.floor((nowDate.getTime() - timestamp.getTime()) / 60000))
  const storageTimestamp = parseFlexibleDate(sidecar?.updatedAt)
  const storageAgeMinutes = storageTimestamp
    ? Math.max(0, Math.floor((nowDate.getTime() - storageTimestamp.getTime()) / 60000))
    : null

  if (ageMinutes > INTRADAY_MAX_SERVE_MINUTES) {
    return createResult('missing', 'reject', asOf, 'business-too-old')
  }
  if (storageAgeMinutes != null && storageAgeMinutes > INTRADAY_MAX_SERVE_MINUTES) {
    return createResult('missing', 'reject', asOf, 'storage-too-old')
  }

  const businessStale = ageMinutes > INTRADAY_FRESH_MINUTES
  const storageStale = storageAgeMinutes != null && storageAgeMinutes > INTRADAY_FRESH_MINUTES
  if (businessStale || storageStale) {
    return createResult('stale', 'serve', asOf, businessStale ? 'business-stale' : 'storage-stale')
  }

  return createResult('fresh', 'serve', asOf, 'fresh')
}

export function resolveDegradedFreshness({ payload, sidecar = null, storeType, now = null } = {}) {
  const { clock, nowDate } = resolveNow(now)

  switch (storeType) {
    case 'daily':
      return resolveDailyFreshness({ payload, sidecar, clock })
    case 'weekly':
      return resolveWeeklyFreshness({ payload, sidecar, nowDate })
    case 'intraday':
      return resolveIntradayFreshness({ payload, sidecar, nowDate })
    default:
      throw new Error(`[freshness] unsupported storeType: ${storeType || 'missing'}`)
  }
}
