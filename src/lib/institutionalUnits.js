// @ts-check

import { storageDateDaysAgo } from './datetime.js'
import { isTradingDay, normalizeTradingDayKey, resolveLastTradingDayKey } from './market.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'

export const INSTITUTIONAL_WINDOW_DAYS = 5

const COMPONENT_ALIASES = Object.freeze({
  foreign: ['foreign', 'foreignInvestor', 'Foreign_Investor', 'foreignNet'],
  investment: ['investment', 'investmentTrust', 'trust', 'Investment_Trust', 'investmentNet'],
  dealer: ['dealer', 'Dealer_self', 'Dealer_Hedging', 'dealerNet'],
})

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @returns {string | null}
 */
function readRowDateKey(row) {
  const raw = row?.date ?? row?.tradeDate ?? row?.Date
  if (typeof raw !== 'string') return null
  return normalizeTradingDayKey(raw)
}

/**
 * Collect `days` trading dates ending at or before `latestDate` (newest→oldest)
 * by jumping backward with `resolveLastTradingDayKey` + `storageDateDaysAgo`.
 *
 * @param {string} latestDate
 * @param {number} days
 * @returns {string[]} newest→oldest ISO dates
 */
function collectTrailingTradingDates(latestDate, days) {
  let cursor = resolveLastTradingDayKey(latestDate)
  if (!cursor || !isTradingDay(cursor)) return []
  /** @type {string[]} */
  const dates = []
  for (let step = 0; step < days; step += 1) {
    dates.push(cursor)
    if (dates.length < days) {
      const prevCalendarDay = storageDateDaysAgo(1, new Date(`${cursor}T12:00:00+08:00`))
      const prevTradingDay = resolveLastTradingDayKey(prevCalendarDay)
      if (!prevTradingDay || prevTradingDay >= cursor || !isTradingDay(prevTradingDay)) break
      cursor = prevTradingDay
    }
  }
  return dates
}

/**
 * Resolve the canonical trailing N trading-day window from the latest dated row.
 * Order-independent. Duplicate rows on the same date mark that day as unknown
 * (`row: null`, listed in both `duplicateDates` and `missingDates`).
 *
 * @param {Array<Record<string, unknown>> | null | undefined} rows
 * @param {number} [days]
 * @returns {{
 *   expectedDates: string[],
 *   entries: Array<{ date: string, row: Record<string, unknown> | null }>,
 *   missingDates: string[],
 *   duplicateDates: string[],
 * }}
 */
export function resolveInstitutionalTradingWindow(rows, days = INSTITUTIONAL_WINDOW_DAYS) {
  const empty = { expectedDates: [], entries: [], missingDates: [], duplicateDates: [] }
  if (!Array.isArray(rows) || rows.length === 0) return empty
  const normalizedDays = toNullableNumber(days)
  if (
    normalizedDays == null ||
    !Number.isFinite(normalizedDays) ||
    Math.trunc(normalizedDays) !== normalizedDays ||
    normalizedDays <= 0
  ) {
    return empty
  }

  /** @type {Map<string, { row: Record<string, unknown> | null, count: number }>} */
  const byDate = new Map()
  /** @type {string | null} */
  let latestDate = null
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const dateKey = readRowDateKey(row)
    if (!dateKey) continue
    if (latestDate == null || dateKey > latestDate) latestDate = dateKey
    const existing = byDate.get(dateKey)
    if (!existing) byDate.set(dateKey, { row, count: 1 })
    else byDate.set(dateKey, { row: null, count: existing.count + 1 })
  }
  if (!latestDate) return empty

  const expectedDates = collectTrailingTradingDates(latestDate, normalizedDays)
  if (expectedDates.length < normalizedDays) return empty
  const entries = expectedDates.map((date) => {
    const hit = byDate.get(date)
    return { date, row: hit && hit.count === 1 ? hit.row : null }
  })
  const duplicateDates = expectedDates.filter((date) => (byDate.get(date)?.count ?? 0) > 1)
  const missingDates = entries.filter((entry) => entry.row == null).map((entry) => entry.date)
  return { expectedDates, entries, missingDates, duplicateDates }
}

/**
 * Sum a per-row metric across a resolved trading-day window. Returns `null` if
 * the window is empty, has any missing/duplicate day, or any row produces `null`.
 *
 * @param {{
 *   expectedDates: string[],
 *   entries: Array<{ date: string, row: Record<string, unknown> | null }>,
 *   missingDates: string[],
 * }} window
 * @param {(row: Record<string, unknown>) => number | null} readRowValue
 * @returns {number | null}
 */
export function sumInstitutionalWindowEntries(window, readRowValue) {
  if (
    !window ||
    !Array.isArray(window.expectedDates) ||
    window.expectedDates.length === 0 ||
    window.missingDates.length > 0
  ) {
    return null
  }
  let sum = 0
  for (const entry of window.entries) {
    if (!entry.row) return null
    const value = readRowValue(entry.row)
    if (value == null) return null
    sum += value
  }
  return sum
}

/**
 * Convert raw institutional shares to lots (1 張 = 1000 股) without rounding.
 * Callers that format for display round at the print boundary.
 *
 * @param {number | null | undefined} shares
 * @returns {number | null}
 */
export function sharesToLots(shares) {
  if (typeof shares !== 'number' || !Number.isFinite(shares)) return null
  const lots = shares / 1000
  return lots === 0 ? 0 : lots
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @param {'foreign' | 'investment' | 'dealer'} component
 * @returns {number | null}
 */
export function institutionalComponentShares(row = {}, component) {
  const aliases = COMPONENT_ALIASES[component] || []
  for (const key of aliases) {
    const value = parseFormattedNumber(row?.[key])
    if (value != null) return value
  }
  return null
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @returns {number | null}
 */
export function institutionalRowNetShares(row = {}) {
  const explicitTotal = parseFormattedNumber(row?.total)
  if (explicitTotal != null) return explicitTotal

  const foreign = institutionalComponentShares(row, 'foreign')
  const investment = institutionalComponentShares(row, 'investment')
  const dealer = institutionalComponentShares(row, 'dealer')
  if (foreign == null || investment == null || dealer == null) return null
  return foreign + investment + dealer
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {'foreign' | 'investment' | 'dealer' | 'total'} component
 * @param {number} [days]
 * @returns {number | null}
 */
export function sumInstitutionalNetShares(rows, component = 'total', days) {
  if (!Array.isArray(rows) || rows.length === 0) return null

  const limit = Number.isFinite(days) ? Number(days) : rows.length
  const readValue = (/** @type {Record<string, unknown>} */ row) =>
    component === 'total'
      ? institutionalRowNetShares(row)
      : institutionalComponentShares(row, component)

  if (days !== undefined && days !== null) {
    if (!Number.isFinite(days) || Math.trunc(limit) !== limit || limit <= 0) return null
    const window = resolveInstitutionalTradingWindow(rows, limit)
    return sumInstitutionalWindowEntries(window, readValue)
  }

  let sum = 0
  for (const row of rows) {
    const value = readValue(row)
    if (value == null) return null
    sum += value
  }
  return sum
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {'foreign' | 'investment' | 'dealer' | 'total'} component
 * @param {number} [days]
 * @returns {number | null}
 */
export function sumInstitutionalLots(rows, component = 'total', days) {
  return sharesToLots(sumInstitutionalNetShares(rows, component, days))
}
