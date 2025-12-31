// @ts-check

const DAY_MS = 24 * 60 * 60 * 1000

// Fed FOMC schedules, keyed by policy decision date (final day of meeting).
// Source checked 2026-05-11:
// https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
export const FOMC_ANCHORS_BY_YEAR = Object.freeze({
  2025: Object.freeze([
    { month: 1, day: 29 },
    { month: 3, day: 19 },
    { month: 5, day: 7 },
    { month: 6, day: 18 },
    { month: 7, day: 30 },
    { month: 9, day: 17 },
    { month: 10, day: 29 },
    { month: 12, day: 10 },
  ]),
  2026: Object.freeze([
    { month: 1, day: 28 },
    { month: 3, day: 18 },
    { month: 4, day: 29 },
    { month: 6, day: 17 },
    { month: 7, day: 29 },
    { month: 9, day: 16 },
    { month: 10, day: 28 },
    { month: 12, day: 9 },
  ]),
  2027: Object.freeze([
    { month: 1, day: 27 },
    { month: 3, day: 17 },
    { month: 4, day: 28 },
    { month: 6, day: 9 },
    { month: 7, day: 28 },
    { month: 9, day: 15 },
    { month: 10, day: 27 },
    { month: 12, day: 8 },
  ]),
})

// The FOMC anchors above are authoritative only THROUGH this date (year-end of the
// last listed schedule). Past the final 2027 anchor, buildFomcEvents() emits ZERO
// 'FOMC 利率決議' events for any uncovered year — they SILENTLY drop from the
// event-calendar API (api/event-calendar.js) and the daily-events cron
// (api/cron/collect-daily-events.js) with no alert, because `FOMC_ANCHORS_BY_YEAR[year] || []`
// yields [] for uncovered years. Mirrors the ROOT-C holiday guard
// (src/lib/twse-holidays.js HOLIDAY_CALENDAR_COVERED_THROUGH): make the exhaustion
// LOUD before it fires via a server-health alert + a drift test that forces this
// constant to track the last anchor year. The Fed publishes each year's schedule
// well in advance, so the pre-expiry heads-up leaves ample time to add the next year.
export const FOMC_ANCHORS_COVERED_THROUGH = '2027-12-31'

/** @param {string} key YYYY-MM-DD */
function fomcDateKeyToUtcMs(key) {
  const [year, month, day] = String(key || '')
    .trim()
    .split('-')
    .map(Number)
  if (!year || !month || !day) return NaN
  return Date.UTC(year, month - 1, day)
}

/**
 * True when `referenceDateKey` is within `warnDays` of (or past) the FOMC coverage
 * end — i.e. it's time to add the next Fed schedule before buildFomcEvents() starts
 * silently emitting no FOMC events. Wired into server-health so the alert fires
 * ~warnDays before the exhaustion, not after.
 *
 * @param {string} referenceDateKey YYYY-MM-DD (e.g. today, Asia/Taipei)
 * @param {number} [warnDays=60]
 * @returns {boolean}
 */
export function isFomcCalendarStale(referenceDateKey, warnDays = 60) {
  const refMs = fomcDateKeyToUtcMs(referenceDateKey)
  const coveredMs = fomcDateKeyToUtcMs(FOMC_ANCHORS_COVERED_THROUGH)
  if (Number.isNaN(refMs) || Number.isNaN(coveredMs)) return false
  return refMs >= coveredMs - warnDays * DAY_MS
}

function toIsoDate(value) {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
    if (match) return `${match[1]}-${match[2]}-${match[3]}`
  }

  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 10)
}

function addDaysIso(dateStr, days) {
  const date = new Date(`${dateStr}T00:00:00.000Z`)
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  date.setTime(date.getTime() + Math.max(0, Number(days) || 0) * DAY_MS)
  return date.toISOString().slice(0, 10)
}

function formatIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function getWindow(today, lookaheadDays) {
  const start = toIsoDate(today)
  const end = start ? addDaysIso(start, lookaheadDays) : ''
  return { start, end }
}

function isDateInWindow(dateStr, start, end) {
  return Boolean(dateStr && start && end && dateStr >= start && dateStr <= end)
}

function getWindowYears(start, end) {
  const startYear = Number(start.slice(0, 4))
  const endYear = Number(end.slice(0, 4))
  const years = new Set([startYear, startYear + 1])

  for (let year = startYear; year <= endYear; year += 1) {
    years.add(year)
  }

  return [...years].filter(Number.isFinite).sort((a, b) => a - b)
}

function createFomcEvent(date) {
  return {
    id: `fomc-${date}`,
    date,
    eventDate: date,
    type: 'macro',
    eventType: 'macro',
    source: 'auto-calendar',
    title: 'FOMC 利率決議',
    detail: '聯準會利率決議公布，影響全球股債市場。升息利空成長股、降息利多',
    stocks: [],
    status: 'pending',
    pred: 'neutral',
    predReason: '利率決議結果不確定',
    catalystType: 'macro',
    impact: 'high',
    marketContext: true,
  }
}

function createEarningsEvent(date, label) {
  return {
    id: `earnings-${date}`,
    date,
    eventDate: date,
    type: 'earnings',
    eventType: 'earnings',
    source: 'auto-calendar',
    title: label,
    detail: '財報公布截止日，關注持股財報是否優於預期',
    stocks: [],
    status: 'pending',
    pred: 'neutral',
    predReason: '財報季定期事件',
    catalystType: 'earnings',
    impact: 'high',
  }
}

export function buildFomcEvents(today, lookaheadDays) {
  const { start, end } = getWindow(today, lookaheadDays)
  const events = []

  for (const year of getWindowYears(start, end)) {
    const anchors = FOMC_ANCHORS_BY_YEAR[year] || []
    for (const anchor of anchors) {
      const date = formatIsoDate(year, anchor.month, anchor.day)
      if (isDateInWindow(date, start, end)) events.push(createFomcEvent(date))
    }
  }

  return events
}

export function buildEarningsSeasonDeadlines(today, lookaheadDays) {
  const { start, end } = getWindow(today, lookaheadDays)
  const events = []

  for (const year of getWindowYears(start, end)) {
    const deadlines = [
      { month: 3, day: 31, label: `${year - 1} 年報公布截止` },
      { month: 5, day: 15, label: `${year} Q1 季報公布截止` },
      { month: 8, day: 14, label: `${year} H1 半年報公布截止` },
      { month: 11, day: 14, label: `${year} Q3 季報公布截止` },
    ]

    for (const item of deadlines) {
      const date = formatIsoDate(year, item.month, item.day)
      if (isDateInWindow(date, start, end)) events.push(createEarningsEvent(date, item.label))
    }
  }

  return events
}

export function buildFixedCalendarEvents(today, lookaheadDays) {
  return [
    ...buildFomcEvents(today, lookaheadDays),
    ...buildEarningsSeasonDeadlines(today, lookaheadDays),
  ].sort((a, b) => a.date.localeCompare(b.date))
}
