import { parseFormattedNumber } from './numericUtils.js'
import { isMarketHoliday } from './twse-holidays.js'

// Audit Phase 2A R2 (Codex P1 #4) — `Number(true) === 1` previously
// turned boolean institutional flow rows into +1/+2 fake streaks
// (`foreignStreakDays: 2` from `[{foreign: true}, {foreign: true}]`).
// Route through canonical `toNullableNumber` so booleans + null + ''
// / 'N/A' / 'Infinity' / 'NaN' all collapse to null.
function normalizeDateKey(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const normalized = text.replace(/\//g, '-').slice(0, 10)
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const time = Date.UTC(year, month - 1, day)
  if (!Number.isFinite(time)) return null
  return { date: normalized, time }
}

function readFlow(row, keys) {
  for (const key of keys) {
    const value = parseFormattedNumber(row?.[key])
    if (value != null) return value
  }
  return null
}

function signOf(value) {
  const number = parseFormattedNumber(value)
  if (number == null) return null
  if (number === 0) return 0
  return number > 0 ? 1 : -1
}

function isWeekendUtc(time) {
  const day = new Date(time).getUTCDay()
  return day === 0 || day === 6
}

function hasMissingTradingDateBetween(newer, older) {
  if (!Number.isFinite(newer?.time) || !Number.isFinite(older?.time)) return true
  if (newer.time <= older.time) return true

  const cursor = new Date(older.time)
  cursor.setUTCDate(cursor.getUTCDate() + 1)
  while (cursor.getTime() < newer.time) {
    const date = cursor.toISOString().slice(0, 10)
    if (!isWeekendUtc(cursor.getTime()) && !isMarketHoliday(date)) return true
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return false
}

function normalizeRows(rows = []) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const dateKey = normalizeDateKey(row?.date || row?.tradeDate || row?.Date)
      if (!dateKey) return null
      return {
        date: dateKey.date,
        time: dateKey.time,
        foreign: readFlow(row, [
          'foreign',
          'foreignInvestor',
          'Foreign_Investor_buy_sell',
          'buy_sell_balance',
        ]),
        trust: readFlow(row, [
          'trust',
          'investment',
          'investmentTrust',
          'Investment_Trust_buy_sell',
          'Investment_Trust',
        ]),
        dealer: readFlow(row, [
          'dealer',
          'Dealer_self_buy_sell',
          'Dealer_Hedging_buy_sell',
          'Dealer',
        ]),
      }
    })
    .filter(Boolean)
    .sort((left, right) => right.time - left.time)
}

function computeSignedStreak(rows, key) {
  if (rows.length === 0) return 0
  const latestSign = signOf(rows[0]?.[key])
  if (latestSign == null) return null
  if (latestSign === 0) return 0

  let count = 1
  let previous = rows[0]

  for (const row of rows.slice(1)) {
    if (hasMissingTradingDateBetween(previous, row)) break
    if (signOf(row?.[key]) !== latestSign) break
    count += 1
    previous = row
  }

  return latestSign * count
}

export function getDominantInstitutionalStreakDays(streak = {}) {
  const values = [
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    Number(streak.foreignStreakDays) || 0,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    Number(streak.trustStreakDays) || 0,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    Number(streak.dealerStreakDays) || 0,
  ]
  return values.reduce((best, value) => (Math.abs(value) > Math.abs(best) ? value : best), 0)
}

export function computeInstitutionalStreak(institutional = []) {
  const rows = normalizeRows(institutional)
  const lastBuyDate = rows.find(
    (row) => signOf(row.foreign) === 1 || signOf(row.trust) === 1 || signOf(row.dealer) === 1
  )?.date

  return {
    foreignStreakDays: computeSignedStreak(rows, 'foreign'),
    trustStreakDays: computeSignedStreak(rows, 'trust'),
    dealerStreakDays: computeSignedStreak(rows, 'dealer'),
    lastBuyDate: lastBuyDate || null,
  }
}

export default computeInstitutionalStreak
