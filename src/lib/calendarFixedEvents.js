// @ts-check
import {
  EMERGENCY_MARKET_CLOSURES,
  MARKET_CALENDAR_RECORDS,
  MARKET_CALENDAR_YEARS,
  isMarketHoliday,
} from './twse-holidays.js'

const DAY_MS = 24 * 60 * 60 * 1000
const TWSE_HOLIDAY_URL = 'https://www.twse.com.tw/zh/trading/holiday.html'
const FOMC_CALENDARS_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'
const MOPS_FINANCIALS_URL = 'https://mops.twse.com.tw/mops/#/web/t163sb01'

// Official holiday names copied from config/market-calendar/raw/twse-{2026,2027}.body.
// Dates themselves always come strictly from MARKET_CALENDAR_RECORDS / EMERGENCY_MARKET_CLOSURES.
const MARKET_HOLIDAY_LABELS = Object.freeze({
  '2026-01-01': '中華民國開國紀念日',
  '2026-02-15': '農曆除夕及春節',
  '2026-02-16': '農曆除夕及春節',
  '2026-02-17': '農曆除夕及春節',
  '2026-02-18': '農曆除夕及春節',
  '2026-02-19': '農曆除夕及春節',
  '2026-02-20': '農曆除夕及春節',
  '2026-02-27': '和平紀念日',
  '2026-02-28': '和平紀念日',
  '2026-04-03': '兒童節及民族掃墓節',
  '2026-04-04': '兒童節及民族掃墓節',
  '2026-04-05': '兒童節及民族掃墓節',
  '2026-04-06': '兒童節及民族掃墓節',
  '2026-05-01': '勞動節',
  '2026-06-19': '端午節',
  '2026-09-25': '中秋節',
  '2026-09-28': '孔子誕辰紀念日／教師節',
  '2026-10-09': '國慶日',
  '2026-10-10': '國慶日',
  '2026-10-25': '臺灣光復暨金門古寧頭大捷紀念日',
  '2026-10-26': '臺灣光復暨金門古寧頭大捷紀念日',
  '2026-12-25': '行憲紀念日',
  '2027-01-01': '中華民國開國紀念日',
  '2027-02-04': '農曆除夕及春節',
  '2027-02-05': '農曆除夕及春節',
  '2027-02-06': '農曆除夕及春節',
  '2027-02-07': '農曆除夕及春節',
  '2027-02-08': '農曆除夕及春節',
  '2027-02-09': '農曆除夕及春節',
  '2027-02-10': '農曆除夕及春節',
  '2027-02-28': '和平紀念日',
  '2027-03-01': '和平紀念日',
  '2027-04-04': '兒童節及民族掃墓節',
  '2027-04-05': '兒童節及民族掃墓節',
  '2027-04-06': '兒童節及民族掃墓節',
  '2027-04-30': '勞動節',
  '2027-05-01': '勞動節',
  '2027-06-09': '端午節',
  '2027-09-15': '中秋節',
  '2027-09-28': '孔子誕辰紀念日／教師節',
  '2027-10-10': '國慶日',
  '2027-10-11': '國慶日',
  '2027-10-25': '臺灣光復暨金門古寧頭大捷紀念日',
  '2027-12-24': '行憲紀念日',
  '2027-12-25': '行憲紀念日',
  '2027-12-31': '117年中華民國開國紀念日',
})

const NATIONAL_HOLIDAY_DATES = new Set(
  MARKET_CALENDAR_RECORDS.filter((record) => record.status === 'closed').map(
    (record) => record.date
  )
)
const SETTLEMENT_ONLY_DATES = new Set(
  MARKET_CALENDAR_RECORDS.filter((record) => record.status === 'settlement-only').map(
    (record) => record.date
  )
)
const EMERGENCY_CLOSURE_DATES = new Set(
  (() => {
    const byDate = new Map()
    for (const row of EMERGENCY_MARKET_CLOSURES) {
      if (!byDate.has(row.date)) byDate.set(row.date, new Set())
      byDate.get(row.date).add(row.market)
    }
    return [...byDate.entries()]
      .filter(([, markets]) => markets.has('TWSE') && markets.has('TPEx'))
      .map(([date]) => date)
  })()
)
for (const emergencyDate of EMERGENCY_CLOSURE_DATES) {
  NATIONAL_HOLIDAY_DATES.add(emergencyDate)
}

function isWeekendIso(dateKey) {
  const date = new Date(`${dateKey}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return false
  const day = date.getUTCDay()
  return day === 0 || day === 6
}

/**
 * True when `dateKey` (YYYY-MM-DD) is a national market closure (`closed` in the annual
 * official schedule or an emergency closure affecting both TWSE and TPEx).
 * Settlement-only days return false because offices/banks remain open for filings and stats.
 * @param {unknown} dateKey
 * @returns {boolean}
 */
export function isTaiwanNationalHoliday(dateKey) {
  const iso = toIsoDate(dateKey)
  return Boolean(iso && NATIONAL_HOLIDAY_DATES.has(iso))
}

/**
 * Roll a nominal statutory deadline forward to the next Taiwan business day when it falls
 * on a weekend or national holiday (and optionally on a TWSE settlement-only day).
 * @param {unknown} dateKey
 * @param {{ treatSettlementOnlyAsClosed?: boolean }} [options]
 * @returns {string}
 */
export function resolveNextTaiwanBusinessDay(
  dateKey,
  { treatSettlementOnlyAsClosed = false } = {}
) {
  const start = toIsoDate(dateKey)
  if (!start) return ''
  let cursor = start
  for (let step = 0; step < 21; step += 1) {
    const closed =
      isWeekendIso(cursor) ||
      NATIONAL_HOLIDAY_DATES.has(cursor) ||
      (treatSettlementOnlyAsClosed && SETTLEMENT_ONLY_DATES.has(cursor))
    if (!closed) return cursor
    cursor = addDaysIso(cursor, 1)
  }
  return start
}

/**
 * Return sorted years within `[today, today + lookaheadDays]` that are not yet
 * covered by `MARKET_CALENDAR_YEARS` (e.g. querying into 2028 before TWSE publishes it).
 * @param {Date | string} today
 * @param {number} lookaheadDays
 * @returns {number[]}
 */
export function findUncoveredHolidayYears(today, lookaheadDays) {
  const { start, end } = getWindow(today, lookaheadDays)
  if (!start || !end) return []
  const covered = new Set(MARKET_CALENDAR_YEARS)
  const startYear = Number.parseInt(start.slice(0, 4), 10)
  const endYear = Number.parseInt(end.slice(0, 4), 10)
  if (!Number.isFinite(startYear) || !Number.isFinite(endYear)) return []
  const missing = []
  for (let year = startYear; year <= endYear; year += 1) {
    if (!covered.has(year)) missing.push(year)
  }
  return missing
}

function getTaipeiDateAndMinutes(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return { dateKey: '', minutes: -1 }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const read = (type) => parts.find((part) => part.type === type)?.value || ''
  const year = read('year')
  const month = read('month')
  const day = read('day')
  const hourRaw = Number.parseInt(read('hour'), 10)
  const hour = hourRaw === 24 ? 0 : hourRaw
  const minute = Number.parseInt(read('minute'), 10)
  if (!year || !month || !day || !Number.isFinite(hour) || !Number.isFinite(minute)) {
    return { dateKey: '', minutes: -1 }
  }
  return { dateKey: `${year}-${month}-${day}`, minutes: hour * 60 + minute }
}

/**
 * Latest TWSE trading day whose post-close window (16:30 Asia/Taipei) has passed.
 * Used to judge whether a daily snapshot is stale without false alarms on weekends,
 * national holidays, or the Lunar New Year closure.
 * @param {Date | string} [now]
 * @returns {string}
 */
export function resolveLatestCompletedTradingDayKey(now = new Date()) {
  const { dateKey, minutes } = getTaipeiDateAndMinutes(now)
  if (!dateKey) return ''
  const isCompletedToday =
    !isWeekendIso(dateKey) && !isMarketHoliday(dateKey) && minutes >= 16 * 60 + 30
  if (isCompletedToday) return dateKey

  let cursor = dateKey
  for (let step = 0; step < 21; step += 1) {
    const dt = new Date(`${cursor}T00:00:00.000Z`)
    dt.setUTCDate(dt.getUTCDate() - 1)
    cursor = dt.toISOString().slice(0, 10)
    if (!isWeekendIso(cursor) && !isMarketHoliday(cursor)) return cursor
  }
  return dateKey
}

// Fed FOMC schedules, keyed by policy decision date (final day of meeting).
// 2027 schedule updated by the Federal Reserve on 2026-12-09 (checked 2026-12-23):
// 1/26-27, 3/16-17, 4/27-28, 6/8-9, 7/27-28, 9/14-15, 10/26-27 (strategy meeting), 11/16-17.
// Source: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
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
    { month: 11, day: 17 },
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
    link: FOMC_CALENDARS_URL,
    marketContext: true,
  }
}

function createEarningsEvent(date, label, nominalDate = date) {
  const rolled = date !== nominalDate
  const [, nomM, nomD] = nominalDate.split('-')
  const [, actM, actD] = date.split('-')
  return {
    id: `earnings-${date}`,
    date,
    eventDate: date,
    type: 'earnings',
    eventType: 'earnings',
    source: 'auto-calendar',
    title: label,
    detail: rolled
      ? `原定 ${Number.parseInt(nomM, 10)}/${Number.parseInt(nomD, 10)}，遇假日順延至 ${Number.parseInt(actM, 10)}/${Number.parseInt(actD, 10)} 財報公布截止，關注持股財報是否優於預期`
      : '財報公布截止日，關注持股財報是否優於預期',
    stocks: [],
    status: 'pending',
    pred: 'neutral',
    predReason: '財報季定期事件',
    catalystType: 'earnings',
    impact: 'high',
    link: MOPS_FINANCIALS_URL,
  }
}

function createMarketHolidayEvent(date, status) {
  const isSettlementOnly = status === 'settlement-only'
  const holidayName = isSettlementOnly
    ? ''
    : MARKET_HOLIDAY_LABELS[date] || (EMERGENCY_CLOSURE_DATES.has(date) ? '臨時休市' : '')
  return {
    id: `market-holiday-${date}`,
    date,
    eventDate: date,
    type: 'market',
    eventType: 'market',
    source: 'market-holidays',
    title: isSettlementOnly
      ? '台股無交易｜僅辦理結算交割'
      : holidayName
        ? `台股休市｜${holidayName}`
        : '台股休市',
    detail: isSettlementOnly
      ? '市場無交易，僅辦理給付結算交割作業。'
      : EMERGENCY_CLOSURE_DATES.has(date)
        ? '證交所與櫃買中心公告臨時休市，當日無交易。'
        : `${holidayName ? `${holidayName}，` : ''}台股集中與櫃買市場休市一日，無交易。`,
    stocks: [],
    status: 'pending',
    pred: 'neutral',
    predReason: isSettlementOnly ? '台股結算交割日提醒' : '台股官方休市日',
    catalystType: 'macro',
    impact: 'medium',
    link: TWSE_HOLIDAY_URL,
    marketContext: true,
    needsThesisReview: false,
  }
}

export function buildMarketHolidayEvents(today, lookaheadDays) {
  const { start, end } = getWindow(today, lookaheadDays)
  if (!start || !end) return []

  const statusByDate = new Map()
  for (const record of MARKET_CALENDAR_RECORDS) {
    if (record.status === 'open') continue
    if (!isDateInWindow(record.date, start, end)) continue
    if (isWeekendIso(record.date)) continue
    statusByDate.set(record.date, record.status)
  }
  for (const date of EMERGENCY_CLOSURE_DATES) {
    if (!isDateInWindow(date, start, end)) continue
    if (isWeekendIso(date)) continue
    statusByDate.set(date, 'closed')
  }

  return [...statusByDate.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, status]) => createMarketHolidayEvent(date, status))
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
      const nominalDate = formatIsoDate(year, item.month, item.day)
      const date = resolveNextTaiwanBusinessDay(nominalDate, {
        treatSettlementOnlyAsClosed: false,
      })
      if (isDateInWindow(date, start, end)) {
        events.push(createEarningsEvent(date, item.label, nominalDate))
      }
    }
  }

  return events
}

export function buildFixedCalendarEvents(today, lookaheadDays) {
  return [
    ...buildFomcEvents(today, lookaheadDays),
    ...buildEarningsSeasonDeadlines(today, lookaheadDays),
    ...buildMarketHolidayEvents(today, lookaheadDays),
  ].sort((a, b) => a.date.localeCompare(b.date))
}
