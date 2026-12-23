// @ts-check
import { parseFlexibleDate } from './datetime.js'
import { resolveAccountabilityHit } from './accountabilityRow.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { toNullableNumber } from './numericUtils.js'
import { resolveLastTradingDayKey } from './market.js'
import { isMarketHoliday, MARKET_CALENDAR_RECORDS } from './twse-holidays.js'

const DEFAULT_RECENT_TRADING_DAYS = 5
const annualNonTradingDays = new Set(
  MARKET_CALENDAR_RECORDS.filter((row) => row.status !== 'open').map((row) => row.date)
)

function clampPercent(value) {
  return Math.min(100, Math.max(0, value))
}

function normalizeRateNumber(value) {
  if (!Number.isFinite(value)) return null
  if (value > 0 && value <= 1) return clampPercent(value * 100)
  return clampPercent(value)
}

// Exported so the daily-report composer reuses the SAME hit-rate parser as scoreEntry/computeWeeklyHitRate
// (handles 'X/Y', 'N%', numeric; returns null for missing/'-'/'N/A'/'') instead of a `Number()||0` that
// fabricates 0% from a real '3/4' day or a "no data" row.
export function parseHitRate(value) {
  if (typeof value === 'number') return normalizeRateNumber(value)
  if (typeof value !== 'string') return null

  const raw = value.trim()
  if (!raw) return null

  const fraction = raw.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/)
  if (fraction) {
    const hits = Number(fraction[1])
    const total = Number(fraction[2])
    if (!Number.isFinite(hits) || !Number.isFinite(total) || total <= 0) return null
    return clampPercent((hits / total) * 100)
  }

  const percent = raw.match(/^(-?\d+(?:\.\d+)?)\s*%?$/)
  if (!percent) return null

  return normalizeRateNumber(Number(percent[1]))
}

function formatDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseTimeMinutes(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/)
  if (!match) return 0

  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0
  return hours * 60 + minutes
}

function getEntrySortMeta(entry, index) {
  const date =
    parseFlexibleDate(entry?.date) ||
    parseFlexibleDate(entry?.marketDate) ||
    parseFlexibleDate(entry?.createdAt) ||
    parseFlexibleDate(entry?.timestamp)
  const id = toNullableNumber(entry?.id)

  return {
    entry,
    index,
    dayKey: date ? formatDateKey(date) : null,
    timestamp: date ? date.getTime() : Number.NEGATIVE_INFINITY,
    timeMinutes: parseTimeMinutes(entry?.time),
    id: id ?? 0,
  }
}

function selectRecentRecordRows(analysisHistory, limit) {
  // Whole-input invalid rows only; valid holiday rows, duplicates and rows
  // outside the window are not malformed input.
  const exclusionReasons = { missingDate: 0, invalidDate: 0, invalidEntry: 0 }
  if (!Array.isArray(analysisHistory)) return { rows: [], exclusionReasons }
  const datedRows = []
  for (const [index, entry] of analysisHistory.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      exclusionReasons.invalidEntry += 1
      continue
    }
    if (isFixedFormatDailyReport(entry)) continue
    const row = getEntrySortMeta(entry, index)
    if (!row.dayKey) {
      const hasDate = [entry.date, entry.marketDate, entry.createdAt, entry.timestamp].some(
        (value) => value != null && String(value).trim() !== ''
      )
      if (hasDate) exclusionReasons.invalidDate += 1
      else exclusionReasons.missingDate += 1
      continue
    }
    // Keep PR-H's legacy weekend/scheduled-holiday record days. Only newly
    // proven dual-market emergency closures invalidate an existing record day.
    if (isMarketHoliday(row.dayKey) && !annualNonTradingDays.has(row.dayKey)) continue
    datedRows.push(row)
  }
  if (limit <= 0) return { rows: [], exclusionReasons }
  const seenDays = new Set()
  const rows = datedRows.sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp
    if (b.timeMinutes !== a.timeMinutes) return b.timeMinutes - a.timeMinutes
    if (b.id !== a.id) return b.id - a.id
    return a.index - b.index
  })

  const selected = []
  for (const row of rows) {
    if (seenDays.has(row.dayKey)) continue
    seenDays.add(row.dayKey)
    selected.push(row)
    if (selected.length >= limit) break
  }

  return { rows: selected, exclusionReasons }
}

// The legacy name selects record days, including weekend analyses, newest first.
export function pickRecentTradingEntries(analysisHistory, limit = DEFAULT_RECENT_TRADING_DAYS) {
  return selectRecentRecordRows(analysisHistory, limit).rows.map((row) => row.entry)
}

export function scoreEntry(entry) {
  if (isFixedFormatDailyReport(entry)) return null
  const assessments = Array.isArray(entry?.eventAssessments) ? entry.eventAssessments : []
  // Phase 4A R2 (Codex R1 P1 F6) — share `resolveAccountabilityHit`
  // with WAITING/PARTIAL UI rows. Pre-R2 only `correct === true/false`
  // counted, so a row with `mark: '✓'` scored in PARTIAL UI but was
  // ignored by the dashboard summary — same data, different totals.
  const hits = assessments.map((assessment) => resolveAccountabilityHit(assessment))
  const scoredCount = hits.filter((hit) => hit === true || hit === false).length

  if (scoredCount > 0) {
    return {
      assessmentHits: hits.filter((hit) => hit === true).length,
      assessmentTotal: scoredCount,
      fallbackRate: null,
    }
  }

  const fallbackRate = parseHitRate(entry?.hitRate)
  if (fallbackRate == null) return null

  return {
    assessmentHits: 0,
    assessmentTotal: 0,
    fallbackRate,
  }
}

export function computeWeeklyHitRateDetails(
  analysisHistory,
  { recentTradingDays = DEFAULT_RECENT_TRADING_DAYS } = {}
) {
  const selection = selectRecentRecordRows(analysisHistory, recentTradingDays)
  const recentEntries = selection.rows.map((row) => row.entry)
  const selectedRecordDays = selection.rows.map((row) => row.dayKey).sort()
  const periodStart = selectedRecordDays[0] ?? null
  const periodEnd = selectedRecordDays.at(-1) ?? null
  let assessmentHits = 0
  let assessmentTotal = 0
  let hitDays = 0
  let totalDays = 0
  const fallbackRates = []
  const dayRates = []

  for (const entry of recentEntries) {
    const score = scoreEntry(entry)
    if (!score) continue

    assessmentHits += score.assessmentHits
    assessmentTotal += score.assessmentTotal
    if (score.fallbackRate != null) fallbackRates.push(score.fallbackRate)
    totalDays += 1

    const dayRate =
      score.assessmentTotal > 0
        ? score.assessmentHits / score.assessmentTotal
        : score.fallbackRate != null
          ? score.fallbackRate / 100
          : null
    if (dayRate != null) dayRates.push(dayRate)
    if (dayRate != null && dayRate >= 0.5) hitDays += 1
  }

  // SWEEP-9 (#6): the headline hit-rate must be a per-DAY mean so it agrees with the hitDays/totalDays
  // it returns alongside. The old blend divided (assessmentHits + fallbackHits) by
  // (assessmentTotal + fallbackRates.length) — mixing per-assessment counts with per-day counts —
  // producing a % that contradicted "4/5 天". Each scored trading day now carries weight 1.
  const hitRate =
    dayRates.length > 0
      ? Math.round((dayRates.reduce((sum, rate) => sum + rate, 0) / dayRates.length) * 100)
      : null

  return {
    hitRate,
    assessmentHits,
    assessmentTotal,
    hitDays,
    totalDays,
    fallbackCount: fallbackRates.length,
    consideredEntries: recentEntries.length,
    // The scoring loop increments once for each non-null score, including a valid zero rate.
    scoredEntries: totalDays,
    // This confirms only the input collection, not a read's portfolio/version/status.
    historyStatus: Array.isArray(analysisHistory) ? 'confirmed' : 'unconfirmed',
    selectedRecordDays,
    periodStart,
    periodEnd,
    // Calendar resolution is not proof of a complete close snapshot.
    resolvedTradingDay: periodEnd ? resolveLastTradingDayKey(periodEnd) || null : null,
    excludedEntries: Object.values(selection.exclusionReasons).reduce(
      (sum, count) => sum + count,
      0
    ),
    exclusionReasons: selection.exclusionReasons,
  }
}

export function computeWeeklyHitRate(analysisHistory) {
  return computeWeeklyHitRateDetails(analysisHistory).hitRate
}
