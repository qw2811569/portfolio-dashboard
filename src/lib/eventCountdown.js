import { getEventDateValue } from './eventWindows.js'
import {
  calendarDaysBetween,
  getTaipeiClock,
  normalizeTradingDayKey,
  parseFlexibleDate,
} from './datetime.js'
import { isTradingDay } from './market.js'
import { toNullableNumber } from './numericUtils.js'

function buildLabel(daysUntil) {
  if (!Number.isFinite(daysUntil)) return '日期未定'
  if (daysUntil === 0) return '今天'
  if (daysUntil === -1) return '昨天'
  if (daysUntil === 1) return '1 天後'
  if (daysUntil > 1) return `${daysUntil} 天後`
  return `已過 ${Math.abs(daysUntil)} 天`
}

function resolveTaipeiDateKey(value) {
  const direct = normalizeTradingDayKey(value)
  if (direct) return direct
  const parsed = parseFlexibleDate(value)
  return parsed ? getTaipeiClock(parsed).marketDate : null
}

function resolveTodayMarketDate(now) {
  return resolveTaipeiDateKey(now instanceof Date ? now : now || new Date())
}

function resolveLatestDateKey(values = []) {
  return values.map(resolveTaipeiDateKey).filter(Boolean).sort().at(-1) || null
}

function hasUsableClosePrices(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).some((price) => {
    const normalized = toNullableNumber(price)
    return normalized != null && normalized > 0
  })
}

function resolveBankedCloseDates(event, trackingStart, todayMarketDate) {
  if (!trackingStart || !todayMarketDate) return null

  const dates = new Set()
  for (const entry of Array.isArray(event?.priceHistory) ? event.priceHistory : []) {
    const dateKey = resolveTaipeiDateKey(entry?.date || entry?.asOf)
    if (
      !dateKey ||
      dateKey <= trackingStart ||
      dateKey > todayMarketDate ||
      !isTradingDay(dateKey) ||
      !hasUsableClosePrices(entry?.prices)
    ) {
      continue
    }
    dates.add(dateKey)
  }
  return [...dates].sort()
}

function resolveSourceAsOf(event) {
  return resolveLatestDateKey([
    event?.sourceUpdatedAt,
    event?.generatedAt,
    event?.collectedAt,
    event?.sourceAsOf,
  ])
}

function resolveObservationAsOf(event) {
  const priceHistoryDates = (Array.isArray(event?.priceHistory) ? event.priceHistory : []).map(
    (entry) => entry?.date || entry?.asOf
  )
  return resolveLatestDateKey([
    event?.reviewedAt,
    event?.reviewDate,
    event?.exitDate,
    event?.autoReviewedAt,
    ...priceHistoryDates,
  ])
}

function resolveUrgency(daysUntil) {
  if (!Number.isFinite(daysUntil)) return 'far'
  if (daysUntil <= -1) return 'past'
  if (daysUntil === 0) return 'today'
  if (daysUntil <= 3) return 'imminent'
  if (daysUntil <= 7) return 'soon'
  return 'far'
}

/**
 * Canonical event lifecycle projection. Countdown, review copy, observation
 * readiness, and as-of metadata must all consume this result instead of
 * independently inferring state from the event date.
 */
export function selectEventLifecycleState(event = {}, now = new Date()) {
  const eventValue = getEventDateValue(event)
  const todayMarketDate = resolveTodayMarketDate(now)
  const daysUntil = todayMarketDate ? calendarDaysBetween(todayMarketDate, eventValue) : null
  const trackingStart = resolveTaipeiDateKey(event?.trackingStart)
  const bankedCloseDates = resolveBankedCloseDates(event, trackingStart, todayMarketDate)
  // Readiness is based on banked closes, never elapsed calendar/trading days. A Wednesday render
  // with only Monday + Tuesday closes available still has two observations; Wednesday counts only
  // after its usable close is persisted in priceHistory.
  const observationTradingDays = bankedCloseDates?.length ?? null
  const sourceAsOf = resolveSourceAsOf(event)
  const observationAsOf = resolveObservationAsOf(event)

  let state = 'pending'
  let reviewReady = false
  if (event?.correct === true) {
    state = 'verified_hit'
  } else if (event?.correct === false) {
    state = 'verified_miss'
  } else if (event?.verificationStatus === 'unverifiable') {
    state = 'unverifiable'
  } else if (['closed', 'past', 'completed'].includes(event?.status)) {
    // Terminal + no boolean verdict is an unresolved historical fact. It is
    // not queued for future work, so do not promise "待驗證".
    state = 'unverified'
  } else if (event?.status === 'tracking') {
    state = 'tracking'
    reviewReady = Number.isFinite(observationTradingDays) && observationTradingDays >= 3
  }

  return {
    state,
    daysUntil,
    urgency: resolveUrgency(daysUntil),
    countdownLabel: buildLabel(daysUntil),
    observationTradingDays,
    reviewReady,
    todayMarketDate,
    sourceAsOf,
    observationAsOf,
    bankedCloseDates,
    asOf: observationAsOf || sourceAsOf,
  }
}

export function calculateEventCountdown(event, now = new Date()) {
  const lifecycle = selectEventLifecycleState(event, now)
  const { daysUntil } = lifecycle

  if (daysUntil == null) {
    return {
      daysUntil: null,
      urgency: 'far',
      label: '日期未定',
      autoReviewReady: false,
      asOf: lifecycle.asOf,
      lifecycle,
    }
  }

  return {
    daysUntil,
    urgency: lifecycle.urgency,
    label: lifecycle.countdownLabel,
    autoReviewReady: lifecycle.reviewReady,
    asOf: lifecycle.asOf,
    lifecycle,
  }
}
