import { buildInternalAuthHeaders, withApiAuth } from './_lib/auth-middleware.js'
import { resolveInternalApiOrigin } from './_lib/signed-url.js'
import { getCachedResponse, setCachedResponse } from './_lib/cache.js'
import { readDailyEventsSnapshot } from './_lib/daily-events-store.js'
import { loadPreannouncementCalendarEvents } from './_lib/event-calendar-preannouncements.js'
import {
  MEETING_RETENTION_PAST_DAYS,
  closePastMeetingEvent,
  hasPersistedMeetingMentions,
  mergeMeetingMentions,
  normalizeNewsTimestamp,
  projectMeetingsFromMentions,
  readMeetingMentions,
} from './_lib/daily-event-meetings.js'
import { queryFinMindDataset } from './_lib/finmind-governor.js'
import { companyAliases, hasMeetingChangeNotice, readMeetingDate } from './_lib/meeting-date.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from './_lib/finmind-maintenance.js'
import {
  buildFixedCalendarEvents,
  findUncoveredHolidayYears,
  isTaiwanNationalHoliday,
  resolveLatestCompletedTradingDayKey,
  resolveNextTaiwanBusinessDay,
} from '../src/lib/calendarFixedEvents.js'
import { EVENT_SOURCE_LABELS } from '../src/lib/eventCalendarSourceStatus.js'
import {
  buildCanonicalEventSemanticKey,
  isAnnualShareholderText,
  isDerivedMeetingEvent,
  isExtraordinaryShareholderText,
} from '../src/lib/eventSemanticKey.js'
import { inferEventType } from '../src/lib/eventTypeMeta.js'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import { formatTaipeiDate, normalizeTradingDayKey } from '../src/lib/datetime.js'
import { OFFICIAL_SECURITY_NAMES } from '../src/lib/securityNames.js'
import {
  classifyNewsSource,
  readNewsSourceQualityMode,
  shouldEnforceNewsSourceQuality,
} from '../src/lib/newsSourceQuality.js'
// Vercel Serverless Function — 自動事件行事曆 API
// 整合多種來源產生投資事件：
// 1. MOPS 重大訊息（法說會、股利、重訊）
// 2. 月營收公布日（每月 10 號，遇假日順延）
// 3. TWSE 除權息日程（TWT48U）＋ 07:30 官方公司行動預告檔
// 4. 固定行事曆（FOMC、財報季、台股開休市日）
// 5. 官方總經 / 央行 / 金管會 / 財政部

const FIXED_EVENT_LOOKAHEAD_DAYS = 45
const ANNOUNCEMENT_LOOKBACK_DAYS = 7
const FSC_PRESS_RSS_URL = 'https://www.fsc.gov.tw/RSS/Messages?language=chinese&serno=201202290009'
const CBC_PRESS_LIST_URL = 'https://www.cbc.gov.tw/tw/lp-302-1.html'
const CBC_PRESS_LIST_PAGE2_URL = 'https://www.cbc.gov.tw/tw/lp-302-1-2-20.html'
const CBC_BOARD_LIST_URL = 'https://www.cbc.gov.tw/tw/lp-357-1.html'
const CBC_BOARD_SCHEDULE_URL = 'https://www.cbc.gov.tw/tw/cp-357-189514-82841-1.html'
const TWSE_EX_RIGHTS_URL = 'https://www.twse.com.tw/exchangeReport/TWT48U?response=json'
const MOF_TRADE_NEWS_URL = 'https://www.mof.gov.tw/singlehtml/121?cntId=1201'
const DGBAS_RELEASE_CALENDAR_URL =
  'https://www.stat.gov.tw/News_NoticeCalendar.aspx?n=3717&page=1&PageSize=50'
const TWSE_EX_RIGHTS_PAGE_URL = 'https://www.twse.com.tw/zh/page/trading/exchange/TWT48U.html'
const DGBAS_GDP_ADVANCE_TABLE = '國民所得概估統計'
const DGBAS_GDP_FINAL_TABLE = '國內生產毛額、國民所得、經濟成長率及平減指數'
const DGBAS_GDP_NEWS_URL = 'https://www.stat.gov.tw/News.aspx?n=3703&sms=10980'
const MOPS_REVENUE_PAGE_URL = 'https://mops.twse.com.tw/mops/#/web/t21sc04_ifrs'
const MOPS_CONFERENCE_PAGE_URL = 'https://mops.twse.com.tw/mops/#/web/t100sb02_1'
const MOPS_DIVIDEND_PAGE_URL = 'https://mops.twse.com.tw/mops/#/web/t05st09_2'
const MOPS_CAPITAL_REDUCTION_PAGE_URL = 'https://mops.twse.com.tw/mops/#/web/t05st01'
const DETAIL_CACHE_TTL_SECONDS = 300
const DETAIL_CONCURRENCY_LIMIT = 2
const MARKET_CONTEXT_SOURCES = new Set([
  'dgbas-calendar',
  'cbc-calendar',
  'cbc-board',
  'cbc-fx',
  'cbc-news',
  'fsc-rss',
  'mof-calendar',
  'market-holidays',
])
const LOCAL_SOURCE_KEYS = new Set([
  'revenue-calendar',
  'fixed-calendar',
  'market-holidays',
  'dividend-season',
])

const SOURCE_MERGE_PRIORITY = Object.freeze({
  'twse-ex-rights': 100,
  preannouncements: 100,
  mops: 100,
  'mops-shareholder': 100,
  'dgbas-calendar': 100,
  'cbc-board': 100,
  'cbc-fx': 100,
  'cbc-calendar': 100,
  'mof-calendar': 100,
  'market-holidays': 100,
  'shareholder-announcement': 95,
  'fsc-rss': 90,
  'cbc-news': 90,
  'auto-calendar': 80,
  'finmind-dividend': 60,
  'finmind-capital-reduction': 60,
  'finmind-news': 50,
  'gemini-research': 40,
})

function resolveCompanyLabel(code, explicitName = '') {
  const normalizedCode = normalizeText(code).toUpperCase()
  if (!normalizedCode) return normalizeText(explicitName)
  const name = normalizeText(explicitName) || OFFICIAL_SECURITY_NAMES.get(normalizedCode) || ''
  return name && name !== normalizedCode ? `${name}(${normalizedCode})` : normalizedCode
}

function formatHoldingSummary(stockCodes = [], maxNames = 3) {
  const list = Array.isArray(stockCodes) ? stockCodes.filter(Boolean) : []
  if (list.length === 0) return ''
  const shown = list.slice(0, maxNames).map((code) => resolveCompanyLabel(code))
  return list.length > maxNames ? `${shown.join('、')} 等 ${list.length} 檔` : shown.join('、')
}

function sourceStatusEntry(
  sourceKey,
  { status, count = 0, reason = '', failedCount = null, totalCount = null }
) {
  const parsedFailed = toNullableNumber(failedCount)
  const parsedTotal = toNullableNumber(totalCount)
  return {
    status,
    count,
    label: EVENT_SOURCE_LABELS[sourceKey] || sourceKey,
    ...(reason ? { reason } : {}),
    ...(parsedFailed != null ? { failedCount: parsedFailed } : {}),
    ...(parsedTotal != null ? { totalCount: parsedTotal } : {}),
  }
}

function toSafeSourceErrorReason(error) {
  const msg = String(error?.message || '')
  if (/timeout|aborted/i.test(msg)) return 'timeout'
  const httpMatch = msg.match(/\((\d{3})\)/)
  if (httpMatch) return `http_${httpMatch[1]}`
  return 'fetch_failed'
}

let detailActive = 0
const detailQueue = []

function createAbortError(message = 'event-calendar detail request aborted') {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function isAbortError(error) {
  return error?.name === 'AbortError'
}

export function throwIfDetailAborted(signal) {
  if (!signal?.aborted) return
  throw createAbortError()
}

function mergeAbortSignals(signal, timeoutMs) {
  const signals = []
  if (signal) signals.push(signal)
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    signals.push(AbortSignal.timeout(timeoutMs))
  }
  if (signals.length === 0) return undefined
  if (signals.length === 1) return signals[0]
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals)

  const controller = new AbortController()
  const abort = () => controller.abort()
  for (const item of signals) {
    if (item.aborted) {
      abort()
      break
    }
    item.addEventListener('abort', abort, { once: true })
  }
  return controller.signal
}

export function todayTpeKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? '' : formatTaipeiDate(date)
}

function pumpDetailQueue() {
  while (detailActive < DETAIL_CONCURRENCY_LIMIT && detailQueue.length > 0) {
    const job = detailQueue.shift()
    if (job.signal?.aborted) {
      job.reject(createAbortError())
      continue
    }

    detailActive += 1
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        detailActive -= 1
        pumpDetailQueue()
      })
  }
}

export function runDetailLimited(_key, task, signal) {
  if (signal?.aborted) return Promise.reject(createAbortError())

  return new Promise((resolve, reject) => {
    const job = { task, signal, resolve, reject }
    detailQueue.push(job)
    pumpDetailQueue()
  })
}

function normalizeText(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripHtml(value) {
  return normalizeText(value)
}

function clampDay(year, month, day) {
  const lastDay = new Date(year, month, 0).getDate()
  return Math.min(Math.max(day, 1), lastDay)
}

function formatIsoDate(year, month, day) {
  const resolvedDay = clampDay(year, month, day)
  return `${year}-${String(month).padStart(2, '0')}-${String(resolvedDay).padStart(2, '0')}`
}

export function parseRocDateString(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const isoMatch = raw.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`
  }

  const rocMatch = raw.match(/(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (rocMatch) {
    const year = Number(rocMatch[1]) + 1911
    const month = Number(rocMatch[2])
    const day = Number(rocMatch[3])
    return formatIsoDate(year, month, day)
  }

  const compactMatch = raw.match(/(\d{3})(\d{2})(\d{2})/)
  if (compactMatch) {
    const year = Number(compactMatch[1]) + 1911
    const month = Number(compactMatch[2])
    const day = Number(compactMatch[3])
    return formatIsoDate(year, month, day)
  }

  return null
}

function parseRocDateTimeString(value) {
  const raw = String(value || '').trim()
  const date = parseRocDateString(raw)
  if (!date) return null

  const amPmMatch = raw.match(/(上午|下午)\s*(\d{1,2})\s*(?:[:時]\s*(\d{1,2})\s*分?)?/)
  if (amPmMatch) {
    let hour = Number.parseInt(amPmMatch[2], 10)
    const minute = amPmMatch[3] ? Number.parseInt(amPmMatch[3], 10) : 0
    if (amPmMatch[1] === '下午' && hour < 12) hour += 12
    if (amPmMatch[1] === '上午' && hour === 12) hour = 0
    return {
      date,
      time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    }
  }

  const timeMatch = raw.match(/(\d{1,2})\s*[:時]\s*(\d{2})\s*分?/)
  const time = timeMatch
    ? `${String(Number.parseInt(timeMatch[1], 10)).padStart(2, '0')}:${String(
        Number.parseInt(timeMatch[2], 10)
      ).padStart(2, '0')}`
    : ''

  return {
    date,
    time,
  }
}

function readNumericDateToken(value) {
  const match = String(value || '').match(/(\d{1,2})/)
  return match ? Number.parseInt(match[1], 10) : null
}

function nthBusinessDayAfterMonthEnd(year, month, nth = 5) {
  // `month` is 1-based (1 = January, 12 = December). Date.UTC expects 0-based monthIndex.
  const cursor = new Date(Date.UTC(year, month - 1, 1))
  let businessCount = 0

  while (businessCount < nth) {
    const day = cursor.getUTCDay()
    const iso = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(
      2,
      '0'
    )}-${String(cursor.getUTCDate()).padStart(2, '0')}`
    if (day !== 0 && day !== 6 && !isTaiwanNationalHoliday(iso)) {
      businessCount += 1
      if (businessCount === nth) return iso
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  return formatIsoDate(year, month, nth)
}

function shiftDate(date, days) {
  const key = addDateOnlyDays(resolveTaipeiDateKey(date), days)
  return key ? new Date(`${key}T12:00:00+08:00`) : new Date(NaN)
}

function toAbsoluteUrl(baseUrl, href) {
  if (!href) return ''
  try {
    return new URL(String(href).trim(), baseUrl).toString()
  } catch {
    return ''
  }
}

function toHttpsUrl(value) {
  const href = String(value || '').trim()
  if (!href) return ''
  if (href.startsWith('http://')) return `https://${href.slice('http://'.length)}`
  return href
}

function isIsoDateInWindow(dateStr, startDate, endDate) {
  if (!dateStr) return false
  const normalized = parseRocDateString(dateStr) || dateStr
  if (!normalized) return false
  return isDateInRange(normalized, startDate, endDate)
}

function sanitizeHttpLink(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? raw : ''
  } catch {
    return ''
  }
}

function formatTrimmedDecimal(value, maxDecimals = 4) {
  return value.toFixed(maxDecimals).replace(/\.?0+$/, '')
}

function sumNullableNumbers(...values) {
  const known = values.map(toNullableNumber).filter((value) => value != null)
  if (known.length === 0) return null
  return toNullableNumber(known.reduce((sum, value) => sum + value, 0).toFixed(8))
}

function isMonthlyRevenueEligibleCode(code) {
  return /^[1-9]\d{3}$/.test(
    String(code || '')
      .trim()
      .toUpperCase()
  )
}

function createCalendarEvent({
  id,
  date,
  title,
  detail = '',
  source = 'auto-calendar',
  type = 'macro',
  eventType = '',
  eventSubType = '',
  recordType = 'event',
  stocks = [],
  status = 'pending',
  pred = 'neutral',
  predReason = '',
  catalystType = 'macro',
  impact = 'medium',
  link = '',
  time = '',
  marketSegment = '',
  canonicalSource = '',
  needsThesisReview,
  sourceUpdatedAt = '',
  ...rest
}) {
  const normalizedDate = parseRocDateString(date) || String(date || '').trim()
  if (!normalizedDate) return null
  const resolvedEventType =
    eventType || inferEventType({ type, title, detail, source, catalystType })
  const stockList = Array.isArray(stocks) ? stocks : []
  const marketContext =
    typeof rest.marketContext === 'boolean'
      ? rest.marketContext
      : stockList.length === 0 &&
        String(catalystType || '').toLowerCase() === 'macro' &&
        MARKET_CONTEXT_SOURCES.has(String(source || '').toLowerCase())

  return {
    id,
    date: normalizedDate,
    eventDate: normalizedDate,
    type,
    eventType: resolvedEventType,
    eventSubType: String(eventSubType || '').trim() || null,
    recordType,
    source,
    title,
    detail,
    stocks: stockList,
    status,
    pred,
    predReason,
    catalystType,
    impact,
    link: sanitizeHttpLink(link),
    time,
    marketSegment,
    canonicalSource: String(canonicalSource || '').trim() || null,
    needsThesisReview:
      typeof needsThesisReview === 'boolean'
        ? needsThesisReview
        : recordType === 'event' && resolvedEventType !== 'informational',
    sourceUpdatedAt: String(sourceUpdatedAt || '').trim() || null,
    marketContext,
    ...rest,
  }
}

function formatDateForFinMind(value = new Date()) {
  return resolveTaipeiDateKey(value) || ''
}

export function coerceMonthDayToIso(month, day, baseDate = new Date()) {
  const m = toNullableNumber(month)
  const d = toNullableNumber(day)
  if (
    m == null ||
    d == null ||
    !Number.isInteger(m) ||
    !Number.isInteger(d) ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > 31
  ) {
    return null
  }
  const normalizedTs = typeof baseDate === 'string' ? normalizeNewsTimestamp(baseDate) : ''
  const baseKey = (normalizedTs ? normalizedTs.slice(0, 10) : '') || resolveTaipeiDateKey(baseDate)
  if (!baseKey) return null
  const [baseYear, baseMonth, baseDay] = baseKey.split('-').map((part) => Number.parseInt(part, 10))
  const baseMs = Date.UTC(baseYear, baseMonth - 1, baseDay)

  let bestIso = null
  let bestAbsDiff = Infinity
  let bestMs = -Infinity

  for (const year of [baseYear - 1, baseYear, baseYear + 1]) {
    const candidateMs = Date.UTC(year, m - 1, d)
    const probe = new Date(candidateMs)
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== m - 1 ||
      probe.getUTCDate() !== d
    ) {
      continue
    }
    const absDiff = Math.abs(candidateMs - baseMs)
    if (absDiff < bestAbsDiff || (absDiff === bestAbsDiff && candidateMs > bestMs)) {
      bestAbsDiff = absDiff
      bestMs = candidateMs
      bestIso = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  return bestIso
}

function extractFullDate(raw) {
  const isoMatch = raw.match(/(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})/)
  if (isoMatch) {
    return formatIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
  }

  const fullYearMatch = raw.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (fullYearMatch) {
    return formatIsoDate(
      Number(fullYearMatch[1]),
      Number(fullYearMatch[2]),
      Number(fullYearMatch[3])
    )
  }

  const rocMatch = raw.match(/(?<!\d)(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (rocMatch) {
    return formatIsoDate(Number(rocMatch[1]) + 1911, Number(rocMatch[2]), Number(rocMatch[3]))
  }

  const rocSlashMatch = raw.match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/)
  if (rocSlashMatch) {
    return formatIsoDate(
      Number(rocSlashMatch[1]) + 1911,
      Number(rocSlashMatch[2]),
      Number(rocSlashMatch[3])
    )
  }

  return null
}

export function extractIsoDateFromText(text = '', baseDate = new Date()) {
  const raw = normalizeText(text)
  if (!raw) return null
  const withYear = extractFullDate(raw)
  if (withYear) return withYear

  const monthDayMatch = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (monthDayMatch) {
    return coerceMonthDayToIso(
      Number.parseInt(monthDayMatch[1], 10),
      Number.parseInt(monthDayMatch[2], 10),
      baseDate
    )
  }

  return null
}

function extractSouvenirText(text = '') {
  const raw = normalizeText(text)
  if (!raw) return ''
  const souvenirMatch =
    raw.match(/紀念品(?:為|：|:)?\s*([^，。；]+)/) || raw.match(/贈品(?:為|：|:)?\s*([^，。；]+)/)
  return normalizeText(souvenirMatch?.[1] || '')
}

async function fetchText(url, timeoutMs = 4500, signal = null) {
  const response = await fetch(url, {
    signal: mergeAbortSignals(signal, timeoutMs),
    headers: {
      Accept:
        'text/html, application/rss+xml, application/xml, text/xml;q=0.9, application/json;q=0.8',
      'User-Agent': 'portfolio-dashboard/1.0',
    },
  })
  if (!response.ok) {
    throw new Error(`fetch failed (${response.status}) for ${url}`)
  }
  return response.text()
}

function parseRssDateString(raw) {
  const direct = parseRocDateString(raw)
  if (direct) return direct
  const parsed = new Date(String(raw || '').trim())
  if (Number.isNaN(parsed.getTime())) return ''
  return formatTaipeiDate(parsed)
}

function parseRssItems(xml = '') {
  const items = []
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi
  for (const match of xml.matchAll(itemRegex)) {
    const block = match[1] || ''
    const title = normalizeText(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '')
    const link = toHttpsUrl(normalizeText(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || ''))
    const pubDate = normalizeText(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '')
    if (!title || !pubDate) continue
    items.push({
      title,
      link,
      pubDate: parseRssDateString(pubDate) || pubDate,
    })
  }
  return items
}

function parseCbcPressList(html = '') {
  const rows = []
  const itemRegex =
    /<li><span class="num">\d+<\/span><time>(\d{4}-\d{2}-\d{2})<\/time><a href="([^"]+)" title="([^"]+)">/g
  for (const match of html.matchAll(itemRegex)) {
    rows.push({
      date: match[1],
      link: toAbsoluteUrl(CBC_PRESS_LIST_URL, match[2]),
      title: stripHtml(match[3]),
    })
  }
  return rows
}

export function parseCbcBoardScheduleLinks(html = '') {
  const links = []
  for (const row of parseCbcPressList(html)) {
    const yearMatch = row.title.match(/(\d{2,3})\s*年.*理監事聯席會議預定日期/)
    if (!yearMatch) continue
    const rocYear = Number.parseInt(yearMatch[1], 10)
    if (!Number.isFinite(rocYear)) continue
    links.push({
      year: rocYear + 1911,
      title: row.title,
      link: row.link,
    })
  }
  return links
}

function parseCbcBoardScheduleDates(html = '') {
  return [...html.matchAll(/(\d{2,3})年(\d{1,2})月(\d{1,2})日/g)].map((match) =>
    formatIsoDate(
      Number.parseInt(match[1], 10) + 1911,
      Number.parseInt(match[2], 10),
      Number.parseInt(match[3], 10)
    )
  )
}

function extractStatCalendarMeta(html = '') {
  const compact = html.replace(/\s+/g, ' ')
  const vueIndex = compact.indexOf('VueData')
  if (vueIndex < 0) return null
  const slice = compact.slice(vueIndex)
  const yearMatch = slice.match(/"year"\s*:\s*(\d{3,4})/)
  const monthMatch = slice.match(/"month"\s*:\s*(\d{1,2})/)
  if (!yearMatch || !monthMatch) return null
  const rawYear = Number.parseInt(yearMatch[1], 10)
  const month = Number.parseInt(monthMatch[1], 10)
  if (!Number.isFinite(rawYear) || !Number.isFinite(month) || month < 1 || month > 12) return null
  return {
    baseYear: rawYear < 1911 ? rawYear + 1911 : rawYear,
    baseMonth: month,
  }
}

function buildStatCalendarDate(baseYear, baseMonth, monthIndex, item = {}) {
  const day = readNumericDateToken(item?.date)
  if (!day) return null
  const totalMonths = baseMonth - 1 + monthIndex
  const entryYear = baseYear + Math.floor(totalMonths / 12)
  const entryMonth = (totalMonths % 12) + 1
  return formatIsoDate(entryYear, entryMonth, day)
}

function extractStatCalendarTimedatas(html = '', name = '') {
  if (!html || !name) return []
  const compact = html.replace(/\s+/g, ' ')
  const pattern = new RegExp(
    `"name":"${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}".*?"timedatas":(\\[[\\s\\S]*?\\])\\s*,\\"IsPressConference\\"`,
    'i'
  )
  const match = compact.match(pattern)
  if (!match) return []
  try {
    return JSON.parse(match[1])
  } catch {
    return []
  }
}

function parseRocStatsMonthNotice(notice = '', fallbackDateIso = '') {
  const cleaned = normalizeText(notice).replace(/[()\s]/g, '')
  const match = cleaned.match(/^(\d{3})(\d{2})$/)
  if (match) {
    const year = Number.parseInt(match[1], 10) + 1911
    const month = Number.parseInt(match[2], 10)
    if (month >= 1 && month <= 12) {
      return `${year}/${String(month).padStart(2, '0')}`
    }
  }
  const isoMatch = String(fallbackDateIso || '').match(/^(\d{4})-(\d{2})-\d{2}$/)
  if (isoMatch) {
    const statsMonth = new Date(
      Date.UTC(Number.parseInt(isoMatch[1], 10), Number.parseInt(isoMatch[2], 10) - 2, 1)
    )
    return `${statsMonth.getUTCFullYear()}/${String(statsMonth.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return ''
}

function isEstimatedCalendarEvent(event) {
  return Boolean(event?.estimated) || String(event?.title || '').includes('（預估）')
}

export function buildDgbasMacroCalendarEvents(
  html = '',
  { today = new Date(), rangeDays = 30 } = {}
) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endDate = addDateOnlyDays(todayKey, rangeDays)
  const todayYear = Number.parseInt(String(todayKey || '').slice(0, 4), 10)
  if (!todayKey || !endDate || !Number.isFinite(todayYear)) return events

  const vueMeta = extractStatCalendarMeta(html)
  const baseYear = vueMeta ? vueMeta.baseYear : todayYear
  const baseMonth = vueMeta ? vueMeta.baseMonth : 1

  const gdpAdvanceTimedatas = extractStatCalendarTimedatas(html, DGBAS_GDP_ADVANCE_TABLE)
  for (let monthIndex = 0; monthIndex < gdpAdvanceTimedatas.length; monthIndex += 1) {
    for (const item of gdpAdvanceTimedatas[monthIndex] || []) {
      const date = buildStatCalendarDate(baseYear, baseMonth, monthIndex, item)
      if (!isIsoDateInWindow(date, today, endDate)) continue
      const quarter = normalizeText(item.notice || '').replace(/[()]/g, '')
      const time = normalizeText(item.time || '')
      events.push(
        createCalendarEvent({
          id: `dgbas-gdp-advance-${quarter || date}`,
          date,
          time,
          type: 'macro',
          source: 'dgbas-calendar',
          title: quarter ? `${quarter} GDP 概估` : 'GDP 概估',
          detail: '主計總處先給市場一個季度輪廓，電子、航運與景氣循環股通常會先對這組數字有反應。',
          predReason: '官方 GDP 概估時點',
          catalystType: 'macro',
          impact: 'high',
          link: DGBAS_GDP_NEWS_URL,
          marketSegment: 'macro',
        })
      )
    }
  }

  const gdpTimedatas = extractStatCalendarTimedatas(html, DGBAS_GDP_FINAL_TABLE)
  const forecastTimedatas = extractStatCalendarTimedatas(html, '經濟預測')
  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    const gdpEntry = (gdpTimedatas[monthIndex] || [])[0] || null
    const forecastEntry = (forecastTimedatas[monthIndex] || [])[0] || null
    const referenceEntry = gdpEntry || forecastEntry
    if (!referenceEntry) continue
    const date = buildStatCalendarDate(baseYear, baseMonth, monthIndex, referenceEntry)
    if (!isIsoDateInWindow(date, today, endDate)) continue
    const time = normalizeText(referenceEntry.time || gdpEntry?.time || forecastEntry?.time || '')
    const notice = normalizeText(gdpEntry?.notice || forecastEntry?.notice || '').replace(
      /[()]/g,
      ''
    )
    const byDeadline = /以前/.test(String(referenceEntry.date || ''))
    const noticeDisplay = notice.replace(/~/g, '～')
    const deadlineMonth = Number.parseInt(date.slice(5, 7), 10)
    const deadlineDay = Number.parseInt(date.slice(8, 10), 10)
    events.push(
      createCalendarEvent({
        id: `dgbas-gdp-final-${notice || date}`,
        date,
        time: byDeadline ? '' : time,
        type: 'macro',
        source: 'dgbas-calendar',
        title: byDeadline
          ? `GDP ${noticeDisplay} 更新（最晚 ${deadlineMonth}/${deadlineDay}，確定日未公布）`
          : `GDP ${noticeDisplay} 更新`,
        detail: '這天會把 GDP、國民所得與年度展望一起攤開來看，市場會順手重估出口鏈與內需節奏。',
        predReason: '官方 GDP / 經濟預測更新時點',
        catalystType: 'macro',
        impact: 'high',
        link: DGBAS_RELEASE_CALENDAR_URL,
        marketSegment: 'macro',
      })
    )
  }

  const cpiTimedatas = extractStatCalendarTimedatas(html, '消費者物價指數')
  const hasCalendarPayload =
    Boolean(vueMeta) ||
    gdpAdvanceTimedatas.length > 0 ||
    gdpTimedatas.length > 0 ||
    forecastTimedatas.length > 0 ||
    cpiTimedatas.length > 0
  if (!hasCalendarPayload) return events.filter(Boolean)

  const rawCpiEntryCount = countStatCalendarEntries(cpiTimedatas)
  // Track every stats month present in the official calendar (even outside [today, endDate])
  // so a passed official release (e.g. 2026-11-05) never triggers a guessed fallback the next day.
  const officialCpiStatsMonths = new Set()
  for (let monthIndex = 0; monthIndex < cpiTimedatas.length; monthIndex += 1) {
    for (const item of cpiTimedatas[monthIndex] || []) {
      const date = buildStatCalendarDate(baseYear, baseMonth, monthIndex, item)
      if (!date) continue
      const label = parseRocStatsMonthNotice(item?.notice, date)
      if (!label) continue
      officialCpiStatsMonths.add(label)
      if (!isIsoDateInWindow(date, today, endDate)) continue
      const time = normalizeText(item?.time || '') || '16:00'
      events.push(
        createCalendarEvent({
          id: `dgbas-cpi-${date}`,
          date,
          time,
          type: 'macro',
          source: 'dgbas-calendar',
          title: `${label} CPI / PPI 公布`,
          detail: '行政院主計總處預告日曆公布之物價指數（CPI / PPI）發布時點。',
          predReason: '主計總處預告日曆官方發布時點',
          catalystType: 'macro',
          impact: 'high',
          link: DGBAS_RELEASE_CALENDAR_URL,
          marketSegment: 'macro',
          estimated: false,
        })
      )
    }
  }

  // When VueData is present but the CPI table itself disappeared, or rows exist whose date column
  // could not be parsed (e.g. renamed field on stat.gov.tw), do NOT fabricate estimated CPI dates.
  if (
    (vueMeta && cpiTimedatas.length === 0) ||
    (rawCpiEntryCount > 0 && officialCpiStatsMonths.size === 0)
  ) {
    return events.filter(Boolean)
  }

  const [, todayMonth] = todayKey.split('-').map((part) => Number.parseInt(part, 10))
  const endMonthKey = endDate.slice(0, 7)
  for (let offset = 0; offset < 12; offset += 1) {
    const releaseMonthAnchor = new Date(Date.UTC(todayYear, todayMonth - 1 + offset, 1))
    const releaseYear = releaseMonthAnchor.getUTCFullYear()
    const releaseMonth = releaseMonthAnchor.getUTCMonth() + 1
    if (`${releaseYear}-${String(releaseMonth).padStart(2, '0')}` > endMonthKey) break
    const statsMonth = new Date(Date.UTC(releaseYear, releaseMonth - 2, 1))
    const label = `${statsMonth.getUTCFullYear()}/${String(statsMonth.getUTCMonth() + 1).padStart(
      2,
      '0'
    )}`
    if (officialCpiStatsMonths.has(label)) continue
    const releaseDate = nthBusinessDayAfterMonthEnd(releaseYear, releaseMonth, 5)
    if (!isIsoDateInWindow(releaseDate, today, endDate)) continue
    events.push(
      createCalendarEvent({
        id: `dgbas-cpi-${releaseDate}`,
        date: releaseDate,
        time: '16:00',
        type: 'macro',
        source: 'dgbas-calendar',
        title: `${label} CPI / PPI 公布（預估）`,
        detail:
          '官方日期還沒公布，暫依主計總處慣例次月第 5 個工作日推算（遇連假以官方預告日曆為準）。',
        predReason: '官方日期尚未公布，暫依過往發布慣例推估',
        catalystType: 'macro',
        impact: 'high',
        link: DGBAS_RELEASE_CALENDAR_URL,
        marketSegment: 'macro',
        estimated: true,
      })
    )
  }

  return events.filter(Boolean)
}

function formatTwseDividendType(rawType) {
  const cleaned = normalizeText(rawType)
  if (!cleaned) return '除權息'
  if (cleaned === '息') return '除息'
  if (cleaned === '權') return '除權'
  if (cleaned === '權息') return '除權息'
  return cleaned
}

const TWSE_REQUIRED_FIELDS = [
  '除權除息日期',
  '股票代號',
  '名稱',
  '除權息',
  '無償配股率',
  '現金增資配股率',
  '現金增資認購價',
  '現金股利',
]

function countStatCalendarEntries(timedatas = []) {
  if (!Array.isArray(timedatas)) return 0
  let count = 0
  for (const monthItems of timedatas) {
    if (Array.isArray(monthItems)) count += monthItems.length
  }
  return count
}

function hasValidStatCalendarEntry(timedatas = [], vueMeta = null) {
  if (!Array.isArray(timedatas) || !vueMeta) return false
  for (let monthIndex = 0; monthIndex < timedatas.length; monthIndex += 1) {
    for (const item of timedatas[monthIndex] || []) {
      if (buildStatCalendarDate(vueMeta.baseYear, vueMeta.baseMonth, monthIndex, item)) {
        return true
      }
    }
  }
  return false
}

function remapTwseRowsByFields(payload = {}) {
  const rows = Array.isArray(payload?.data) ? payload.data : []
  if (!Array.isArray(payload?.fields)) return rows
  const indices = TWSE_REQUIRED_FIELDS.map((name) => payload.fields.indexOf(name))
  if (indices.includes(-1)) return null
  return rows.map((row) => indices.map((idx) => row?.[idx]))
}

function hasAllTwseRequiredFields(payload = {}) {
  return (
    Array.isArray(payload?.fields) &&
    TWSE_REQUIRED_FIELDS.every((name) => payload.fields.includes(name))
  )
}

export function buildTwseExRightsEventsFromResponse(
  payload = {},
  { today = new Date(), rangeDays = 30, stockCodes = [] } = {}
) {
  const endDate = shiftDate(today, rangeDays)
  const rows = remapTwseRowsByFields(payload)
  if (!rows) return []
  const filterSet =
    Array.isArray(stockCodes) && stockCodes.length > 0
      ? new Set(stockCodes.map((c) => normalizeText(c).toUpperCase()).filter(Boolean))
      : null

  const items = rows
    .map((row) => {
      const date = parseRocDateString(row?.[0])
      if (!isIsoDateInWindow(date, today, endDate)) return null
      const code = normalizeText(row?.[1]).toUpperCase()
      if (filterSet && !filterSet.has(code)) return null
      const name = normalizeText(row?.[2])
      const dividendType = formatTwseDividendType(row?.[3])
      const stockRatio = toNullableNumber(row?.[4])
      const subscribeRatio = toNullableNumber(row?.[5])
      const subscribePriceRaw = stripHtml(row?.[6])
      const subscribePriceNum =
        subscribePriceRaw && subscribePriceRaw !== '-' ? toNullableNumber(subscribePriceRaw) : null
      const subscribePriceLabel =
        subscribePriceNum != null && subscribePriceNum > 0
          ? `${formatTrimmedDecimal(subscribePriceNum, 4)} 元`
          : '尚未公告'
      const cashDividendRaw = stripHtml(row?.[7])
      // ROOT (unannounced ≠ zero): an absent/blank cash-dividend column means TWSE has not
      // announced one. Decide on the RAW string first; only a non-empty raw value may be parsed.
      const cashDividend = cashDividendRaw === '' ? null : toNullableNumber(cashDividendRaw)
      const isRightsIssue = subscribeRatio != null && subscribeRatio > 0
      const hasPositiveCashDividend = cashDividend != null && cashDividend > 0
      const hasPositiveStockDividend = stockRatio != null && stockRatio > 0
      const cashDividendLabel =
        (isRightsIssue && !hasPositiveCashDividend) ||
        (dividendType.includes('權') && !dividendType.includes('息') && cashDividendRaw === '')
          ? ''
          : cashDividend != null
            ? `現金股利 ${formatTrimmedDecimal(cashDividend, 4)} 元`
            : cashDividendRaw || '現金股利待公告'
      // TWSE reports free stock dividend as shares per share (0.10 = 100 shares / 1,000);
      // convert × 10 into TWD per share so it matches FinMind and formatDividendSummary.
      const stockDividend = hasPositiveStockDividend
        ? toNullableNumber((stockRatio * 10).toFixed(8))
        : null
      const stockDividendLabel =
        stockDividend != null
          ? `預計配股 ${formatTrimmedDecimal(stockDividend, 4)} 元（每千股配 ${formatTrimmedDecimal(stockDividend * 100, 2)} 股）`
          : ''
      const subscribeLabel = isRightsIssue
        ? `現金增資：每千股可認 ${formatTrimmedDecimal(subscribeRatio * 1000, 2)} 股，認購價${subscribePriceLabel}`
        : ''
      const detailLead = [cashDividendLabel, stockDividendLabel, subscribeLabel]
        .filter(Boolean)
        .join(' · ')
      const isRightsOnly = isRightsIssue && !hasPositiveCashDividend && !hasPositiveStockDividend

      return {
        event: createCalendarEvent({
          id: `twse-ex-rights-${code}-${date}`,
          date,
          type: 'dividend',
          eventType: 'ex-dividend',
          eventSubType:
            dividendType.includes('權') && !dividendType.includes('息')
              ? 'ex-rights'
              : 'ex-dividend',
          source: 'twse-ex-rights',
          canonicalSource: 'TWSE TWT48U',
          title: `${resolveCompanyLabel(code, name)} ${dividendType}`,
          detail: isRightsOnly
            ? detailLead
            : `${detailLead}，除權息日靠近時，殖利率與填息題材通常會重新被拿出來看。`,
          predReason: 'TWSE 除權息預告表',
          catalystType: 'dividend',
          impact: 'medium',
          link: TWSE_EX_RIGHTS_PAGE_URL,
          marketSegment: 'calendar',
          stocks: code ? [code] : [],
          cashDividend: isRightsOnly ? null : cashDividend != null ? cashDividend : null,
          stockDividend: stockDividend != null ? stockDividend : null,
        }),
        sortCashDividend: !isRightsOnly && cashDividend != null ? cashDividend : -1,
      }
    })
    .filter(Boolean)
    .sort((left, right) => {
      const dateDiff = String(left.event?.date || '').localeCompare(String(right.event?.date || ''))
      if (dateDiff !== 0) return dateDiff
      return right.sortCashDividend - left.sortCashDividend
    })

  return (filterSet ? items : items.slice(0, 8)).map((item) => item.event)
}

export function buildFinMindDividendEventsFromRows(
  rows = [],
  { today = new Date(), rangeDays = 30 } = {}
) {
  const endDate = shiftDate(today, rangeDays)

  return (Array.isArray(rows) ? rows : [])
    .flatMap((row) => {
      const code = normalizeText(row?.stock_id).toUpperCase()
      const explicitName = normalizeText(row?.stock_name) || normalizeText(row?.stock_name_tw)
      const label = resolveCompanyLabel(code, explicitName)
      const year = normalizeText(row?.year)
      const cashDividend = sumNullableNumbers(
        row?.CashEarningsDistribution,
        row?.CashStatutorySurplus
      )
      const stockDividend = sumNullableNumbers(
        row?.StockEarningsDistribution,
        row?.StockStatutorySurplus
      )
      const announcementDate = String(row?.AnnouncementDate || row?.date || '').trim() || null
      const cashDate = String(row?.CashExDividendTradingDate || '').trim()
      const stockDate = String(row?.StockExDividendTradingDate || '').trim()
      const sameDayBoth = Boolean(cashDate && stockDate && cashDate === stockDate)

      const entries = sameDayBoth
        ? [
            {
              eventSubType: 'ex-dividend',
              date: cashDate,
              titleSuffix: '除權息',
            },
          ]
        : [
            {
              eventSubType: 'ex-dividend',
              date: cashDate,
              titleSuffix: '除息',
            },
            {
              eventSubType: 'ex-rights',
              date: stockDate,
              titleSuffix: '除權',
            },
          ]

      return entries
        .map((entry) => {
          if (!isIsoDateInWindow(entry.date, today, endDate)) return null
          const detailParts = []
          if (cashDividend != null && cashDividend > 0) {
            detailParts.push(`預計配息 ${formatTrimmedDecimal(cashDividend, 4)} 元 / 股`)
          }
          if (stockDividend != null && stockDividend > 0) {
            detailParts.push(
              `預計配股 ${formatTrimmedDecimal(stockDividend, 4)} 元（每千股配 ${formatTrimmedDecimal(stockDividend * 100, 2)} 股）`
            )
          }

          return createCalendarEvent({
            id: `finmind-dividend-${code}-${entry.eventSubType}-${entry.date}`,
            date: entry.date,
            type: 'dividend',
            eventType: 'ex-dividend',
            eventSubType: entry.eventSubType,
            source: 'finmind-dividend',
            canonicalSource: 'TaiwanStockDividend',
            title: `${label} ${entry.titleSuffix}`,
            detail:
              detailParts.join(' · ') ||
              '除權息日期以 FinMind canonical source 為準，持股價格會在當日做參考調整。',
            predReason: 'FinMind TaiwanStockDividend',
            catalystType: 'corporate',
            impact: entry.eventSubType === 'ex-dividend' ? 'medium' : 'high',
            link: MOPS_DIVIDEND_PAGE_URL,
            marketSegment: 'calendar',
            stocks: code ? [code] : [],
            cashDividend: cashDividend != null ? cashDividend : null,
            stockDividend: stockDividend != null ? stockDividend : null,
            dividendYear: year || null,
            announcementDate,
          })
        })
        .filter(Boolean)
    })
    .sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')))
}

export function buildCapitalReductionEventsFromRows(
  rows = [],
  { today = new Date(), rangeDays = 30 } = {}
) {
  const endDate = shiftDate(today, rangeDays)

  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const date = String(row?.date || '').trim()
      if (!isIsoDateInWindow(date, today, endDate)) return null

      const code = normalizeText(row?.stock_id).toUpperCase()
      const label = resolveCompanyLabel(code)
      const reason = normalizeText(row?.ReasonforCapitalReduction) || '減資'
      const postReductionReferencePrice = toNullableNumber(row?.PostReductionReferencePrice)

      return createCalendarEvent({
        id: `finmind-capital-reduction-${code}-${date}`,
        date,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'capital-reduction',
        source: 'finmind-capital-reduction',
        canonicalSource: 'TaiwanStockCapitalReductionReferencePrice',
        title: `${label} 減資恢復買賣`,
        detail: `減資原因 ${reason}${postReductionReferencePrice != null ? ` · 參考價 ${postReductionReferencePrice.toFixed(2)}` : ''}`,
        predReason: 'FinMind TaiwanStockCapitalReductionReferencePrice',
        catalystType: 'corporate',
        impact: 'high',
        link: MOPS_CAPITAL_REDUCTION_PAGE_URL,
        marketSegment: 'calendar',
        stocks: code ? [code] : [],
        reasonForCapitalReduction: reason,
        postReductionReferencePrice:
          postReductionReferencePrice != null ? postReductionReferencePrice : null,
      })
    })
    .filter(Boolean)
    .sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')))
}

export function parseMofNextTradeRelease(html = '') {
  const compact = html.replace(/\s+/g, ' ')
  const match = compact.match(
    /海關進出口貿易初步統計.*?發布日期：\s*([0-9]{2,3}年[0-9]{1,2}月[0-9]{1,2}日).*?下次發布日期：\s*([0-9]{2,3}年[0-9]{1,2}月[0-9]{1,2}日(?:下午)?[0-9]{1,2}時(?:[0-9]{1,2}分)?)/i
  )
  if (!match) return null

  const currentRelease = parseRocDateString(match[1])
  const nextRelease = parseRocDateTimeString(match[2])
  if (!nextRelease?.date) return null

  return {
    currentRelease,
    nextReleaseDate: nextRelease.date,
    nextReleaseTime: nextRelease.time || '16:00',
  }
}

function filterRecentWindow(dateStr, today, lookbackDays = ANNOUNCEMENT_LOOKBACK_DAYS) {
  const normalized = parseRocDateString(dateStr)
  if (!normalized) return false
  const startDate = shiftDate(today, -lookbackDays)
  return isDateInRange(normalized, startDate, today)
}

const FSC_MARKET_KEYWORDS =
  /金控|保險|證券|期貨|銀行|基金|ETF|金融科技|數位金融|洗錢|開放銀行|資本市場|股市|房貸|授信/i
const CBC_MARKET_KEYWORDS =
  /理監事|外匯|匯率|外匯存底|金融|五大銀行|信用管制|房貸|人民幣|準備貨幣|CBDC/i

function buildFscAnnouncementEvents(xml, today) {
  return parseRssItems(xml)
    .filter((item) => filterRecentWindow(item.pubDate, today))
    .filter((item) => FSC_MARKET_KEYWORDS.test(item.title))
    .slice(0, 4)
    .map((item, index) =>
      createCalendarEvent({
        id: `fsc-news-${item.pubDate}-${index}`,
        date: item.pubDate,
        type: 'macro',
        source: 'fsc-rss',
        title: item.title,
        detail: '金管會本週有新公告，金融股、券商與保險族群可以留意盤面怎麼消化這個訊息。',
        predReason: '金管會 RSS 新聞稿',
        catalystType: 'macro',
        impact: 'medium',
        link: item.link,
        marketSegment: 'regulator',
      })
    )
    .filter(Boolean)
}

export { buildFscAnnouncementEvents }

async function fetchFscAnnouncementEvents(today, _rangeDays, { signal = null } = {}) {
  try {
    const xml = await fetchText(FSC_PRESS_RSS_URL, 3500, signal)
    if (!/<item[\s>]/i.test(xml)) throw new Error('unexpected_page')
    const events = buildFscAnnouncementEvents(xml, today)
    return {
      events,
      status: events.length > 0 ? 'ok' : 'empty',
      count: events.length,
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('FSC announcements fetch error:', error.message)
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: toSafeSourceErrorReason(error),
    }
  }
}

export function buildCbcAnnouncementEvents(html, today) {
  return parseCbcPressList(html)
    .filter((item) => filterRecentWindow(item.date, today))
    .filter((item) => CBC_MARKET_KEYWORDS.test(item.title))
    .slice(0, 4)
    .map((item) =>
      createCalendarEvent({
        id: `cbc-news-${item.date}-${item.title.slice(0, 18)}`,
        date: item.date,
        type: 'macro',
        source: 'cbc-news',
        title: item.title,
        detail: '央行這週有新訊息，金融、利率敏感與匯率連動族群通常會先有情緒反應。',
        predReason: '央行新聞稿列表',
        catalystType: 'macro',
        impact: /理監事|外匯存底|匯率/.test(item.title) ? 'high' : 'medium',
        link: item.link,
        marketSegment: 'central-bank',
      })
    )
    .filter(Boolean)
}

export function buildCbcBoardMeetingEvents(html, today, rangeDays, link = CBC_BOARD_SCHEDULE_URL) {
  const endDate = shiftDate(today, rangeDays)
  return parseCbcBoardScheduleDates(html)
    .filter((date) => isIsoDateInWindow(date, today, endDate))
    .map((date) =>
      createCalendarEvent({
        id: `cbc-board-${date}`,
        date,
        time: '16:00',
        type: 'macro',
        source: 'cbc-board',
        title: '台灣央行理監事會議',
        detail: '利率與選擇性信用管制通常都在這天定調，金融、營建與高股息族群容易先被點名。',
        predReason: '央行公告之年度理監事會議日期',
        catalystType: 'macro',
        impact: 'high',
        link,
        marketSegment: 'central-bank',
      })
    )
    .filter(Boolean)
}

async function fetchCbcBoardMeetingEvents(today, rangeDays, { signal = null } = {}) {
  try {
    const todayKey = resolveTaipeiDateKey(today)
    const endKey = addDateOnlyDays(todayKey, rangeDays)
    const startYear = Number.parseInt(String(todayKey || '').slice(0, 4), 10)
    const endYear = Number.parseInt(String(endKey || '').slice(0, 4), 10)
    const listHtml = await fetchText(CBC_BOARD_LIST_URL, 3500, signal)
    if (parseCbcPressList(listHtml).length === 0) throw new Error('unexpected_page')
    const scheduleLinks = parseCbcBoardScheduleLinks(listHtml).filter(
      (entry) => entry.year >= startYear && entry.year <= endYear
    )
    const targets =
      scheduleLinks.length > 0
        ? scheduleLinks.slice(0, 2)
        : [{ year: startYear, link: CBC_BOARD_SCHEDULE_URL }]

    const results = await Promise.allSettled(
      targets.map(async (target) => {
        const html = await fetchText(target.link, 3500, signal)
        if (parseCbcBoardScheduleDates(html).length === 0) throw new Error('unexpected_page')
        return buildCbcBoardMeetingEvents(html, today, rangeDays, target.link)
      })
    )
    throwOnSettledAbort(results)
    const events = []
    let failedCount = 0
    let lastError = null
    for (const result of results) {
      if (result.status === 'fulfilled') {
        events.push(...result.value)
      } else {
        failedCount += 1
        lastError = result.reason
      }
    }
    if (events.length === 0 && failedCount === targets.length) {
      return {
        events: [],
        status: 'failed',
        count: 0,
        reason: toSafeSourceErrorReason(lastError),
      }
    }
    return {
      events,
      status: events.length > 0 ? 'ok' : 'empty',
      count: events.length,
      ...(failedCount > 0 ? { reason: `partial_failed:${failedCount}` } : {}),
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC board schedule fetch error:', error.message)
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: toSafeSourceErrorReason(error),
    }
  }
}

export function buildCbcFxCalendarEvents(detailHtml, today, rangeDays, link = CBC_PRESS_LIST_URL) {
  const nextReleaseMatch = String(detailHtml || '').match(
    /下一次之發布時間為\s*([0-9]{2,3}年[0-9]{1,2}月[0-9]{1,2}日)([0-9]{1,2}時[0-9]{2}分)/
  )
  if (!nextReleaseMatch) return []

  const nextReleaseDate = parseRocDateString(nextReleaseMatch[1])
  const nextReleaseTime = normalizeText(nextReleaseMatch[2]).replace('時', ':').replace('分', '')
  if (!nextReleaseDate) return []
  const endDate = shiftDate(today, rangeDays)
  if (!isIsoDateInWindow(nextReleaseDate, today, endDate)) return []

  return [
    createCalendarEvent({
      id: `cbc-fx-${nextReleaseDate}`,
      date: nextReleaseDate,
      time: nextReleaseTime || '16:20',
      type: 'macro',
      source: 'cbc-fx',
      title: '央行外匯存底公布',
      detail: '外匯存底固定在下午更新，台幣、壽險與金控題材通常會順手被拿來比對。',
      predReason: '央行外匯存底新聞稿註記之下次發布時間',
      catalystType: 'macro',
      impact: 'medium',
      link,
      marketSegment: 'central-bank',
    }),
  ].filter(Boolean)
}

async function fetchCbcPressSources(today, rangeDays, { signal = null } = {}) {
  let listHtml = ''
  try {
    listHtml = await fetchText(CBC_PRESS_LIST_URL, 3500, signal)
    if (parseCbcPressList(listHtml).length === 0) throw new Error('unexpected_page')
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC press list fetch error:', error.message)
    const reason = toSafeSourceErrorReason(error)
    return {
      news: { events: [], status: 'failed', count: 0, reason },
      fx: { events: [], status: 'failed', count: 0, reason },
    }
  }

  const newsEvents = buildCbcAnnouncementEvents(listHtml, today)
  const news = {
    events: newsEvents,
    status: newsEvents.length > 0 ? 'ok' : 'empty',
    count: newsEvents.length,
  }

  let latestReserve = parseCbcPressList(listHtml).find((item) => /外匯存底/.test(item.title))
  if (!latestReserve?.link) {
    // Page 1 holds 20 press releases; FX reserve occasionally slips to page 2 during busy weeks.
    try {
      const page2Html = await fetchText(CBC_PRESS_LIST_PAGE2_URL, 3500, signal)
      latestReserve = parseCbcPressList(page2Html).find((item) => /外匯存底/.test(item.title))
    } catch (error) {
      if (isAbortError(error)) throw error
      console.warn('CBC press list page 2 fetch error:', error.message)
      return {
        news,
        fx: {
          events: [],
          status: 'failed',
          count: 0,
          reason: toSafeSourceErrorReason(error),
        },
      }
    }
  }
  if (!latestReserve?.link) {
    return {
      news,
      fx: { events: [], status: 'failed', count: 0, reason: 'unexpected_page' },
    }
  }

  try {
    const detailHtml = await fetchText(latestReserve.link, 3500, signal)
    if (!/下一次之發布時間為\s*[0-9]{2,3}年[0-9]{1,2}月[0-9]{1,2}日/.test(detailHtml)) {
      throw new Error('unexpected_page')
    }
    const fxEvents = buildCbcFxCalendarEvents(detailHtml, today, rangeDays, latestReserve.link)
    return {
      news,
      fx: {
        events: fxEvents,
        status: fxEvents.length > 0 ? 'ok' : 'empty',
        count: fxEvents.length,
      },
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC FX calendar fetch error:', error.message)
    return {
      news,
      fx: {
        events: [],
        status: 'failed',
        count: 0,
        reason: toSafeSourceErrorReason(error),
      },
    }
  }
}

async function fetchTwseExRightsEvents(today, rangeDays, stockCodes = [], { signal = null } = {}) {
  try {
    const response = await fetch(TWSE_EX_RIGHTS_URL, {
      signal: mergeAbortSignals(signal, 3500),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'portfolio-dashboard/1.0',
      },
    })
    if (!response.ok) {
      return {
        events: [],
        status: 'failed',
        count: 0,
        reason: `http_${response.status}`,
      }
    }
    const payload = await response.json()
    if (String(payload?.stat || '').includes('沒有符合條件的資料')) {
      return { events: [], status: 'empty', count: 0 }
    }
    if (!Array.isArray(payload?.data) || !hasAllTwseRequiredFields(payload)) {
      throw new Error('unexpected_page')
    }
    const events = buildTwseExRightsEventsFromResponse(payload, { today, rangeDays, stockCodes })
    return {
      events,
      status: events.length > 0 ? 'ok' : 'empty',
      count: events.length,
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('TWSE ex-rights fetch error:', error.message)
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: toSafeSourceErrorReason(error),
    }
  }
}

/**
 * PD-8: request-scoped record of FinMind's Sunday 00:00–07:00 (Asia/Taipei) refusals. Each FinMind call site
 * below goes through the FinMind transport, which refuses before sending; this keeps the refusal visible in the payload (instead of an empty list read as
 * "no events / no news") and keeps such a payload out of the day cache.
 */
function createFinMindMaintenanceTracker() {
  const mops = { days: 0, failedDays: 0, finmindMaintenanceDays: 0 }
  const tracker = { hit: false, resumeAt: null }
  tracker.note = (error) => {
    if (!isFinMindMaintenanceError(error)) return false
    tracker.hit = true
    tracker.resumeAt = tracker.resumeAt || error.resumeAt || null
    return true
  }
  /** one internal /api/mops-announcements day: its MOPS failure and its FinMind-maintenance state */
  tracker.noteMops = ({ failed = false, finmindMaintenance = null } = {}) => {
    mops.days += 1
    if (failed) mops.failedDays += 1
    if (finmindMaintenance) {
      mops.finmindMaintenanceDays += 1
      tracker.hit = true
      tracker.resumeAt = tracker.resumeAt || finmindMaintenance.resumeAt || null
    }
  }
  tracker.payload = () => ({
    ...(tracker.hit
      ? {
          finmindMaintenance: {
            reason: FINMIND_MAINTENANCE_REASON,
            label: FINMIND_MAINTENANCE_LABEL,
            resumeAt: tracker.resumeAt,
          },
        }
      : {}),
    ...(mops.days ? { sourceStatus: { mops: { ...mops } } } : {}),
  })
  return tracker
}

async function fetchFinMindDividendEvents(
  today,
  rangeDays,
  stockCodes = [],
  { signal = null, maintenance = null } = {}
) {
  if (stockCodes.length === 0) {
    return {
      dividendEvents: [],
      capitalReductionEvents: [],
      dividendStatus: sourceStatusEntry('finmind-dividend', { status: 'empty', count: 0 }),
      capitalReductionStatus: sourceStatusEntry('finmind-capital-reduction', {
        status: 'empty',
        count: 0,
      }),
    }
  }

  const todayKey = resolveTaipeiDateKey(today)
  if (!todayKey) {
    return {
      dividendEvents: [],
      capitalReductionEvents: [],
      dividendStatus: sourceStatusEntry('finmind-dividend', {
        status: 'failed',
        count: 0,
        reason: 'invalid_date',
      }),
      capitalReductionStatus: sourceStatusEntry('finmind-capital-reduction', {
        status: 'failed',
        count: 0,
        reason: 'invalid_date',
      }),
    }
  }
  const startDate = `${Number.parseInt(todayKey.slice(0, 4), 10) - 1}-01-01`
  let dividendFailed = 0
  let dividendMaint = 0
  let capFailed = 0
  let capMaint = 0

  const dividendTasks = stockCodes.map(async (code) => {
    try {
      throwIfDetailAborted(signal)
      const rows = await queryFinMindDataset('dividend', {
        code,
        startDate,
        timeoutMs: 3500,
        signal,
      })
      throwIfDetailAborted(signal)
      return buildFinMindDividendEventsFromRows(rows, { today, rangeDays })
    } catch (error) {
      if (isAbortError(error)) throw error
      if (maintenance?.note(error)) {
        dividendMaint += 1
        return []
      }
      dividendFailed += 1
      console.warn('[event-calendar] FinMind dividend failed:', code, error?.message)
      return []
    }
  })

  const capitalReductionTasks = stockCodes.map(async (code) => {
    try {
      throwIfDetailAborted(signal)
      const rows = await queryFinMindDataset('capitalReductionReferencePrice', {
        code,
        startDate,
        timeoutMs: 3500,
        signal,
      })
      throwIfDetailAborted(signal)
      return buildCapitalReductionEventsFromRows(rows, { today, rangeDays })
    } catch (error) {
      if (isAbortError(error)) throw error
      if (maintenance?.note(error)) {
        capMaint += 1
        return []
      }
      capFailed += 1
      console.warn('[event-calendar] FinMind capital reduction failed:', code, error?.message)
      return []
    }
  })

  const [dividendSettled, capSettled] = await Promise.all([
    Promise.allSettled(dividendTasks),
    Promise.allSettled(capitalReductionTasks),
  ])
  throwOnSettledAbort([...dividendSettled, ...capSettled])
  const dividendEvents = dividendSettled.flatMap((result) =>
    result.status === 'fulfilled' ? result.value : []
  )
  const capitalReductionEvents = capSettled.flatMap((result) =>
    result.status === 'fulfilled' ? result.value : []
  )

  const resolveStatus = (events, failed) => {
    if (failed > 0) return 'failed'
    if (events.length > 0) return 'ok'
    return 'empty'
  }

  return {
    dividendEvents,
    capitalReductionEvents,
    dividendStatus: sourceStatusEntry('finmind-dividend', {
      status: resolveStatus(dividendEvents, dividendFailed),
      count: dividendEvents.length,
      ...(dividendFailed > 0
        ? {
            reason: `failed:${dividendFailed}/${stockCodes.length}`,
            failedCount: dividendFailed,
            totalCount: stockCodes.length,
          }
        : {}),
    }),
    capitalReductionStatus: sourceStatusEntry('finmind-capital-reduction', {
      status: resolveStatus(capitalReductionEvents, capFailed),
      count: capitalReductionEvents.length,
      ...(capFailed > 0
        ? {
            reason: `failed:${capFailed}/${stockCodes.length}`,
            failedCount: capFailed,
            totalCount: stockCodes.length,
          }
        : {}),
    }),
  }
}

function buildDerivedFinMindEvent({
  code = '',
  date = '',
  title = '',
  detail = '',
  link = '',
  source = 'finmind-news',
  eventType = 'strategic',
  eventSubType = '',
  catalystType = 'corporate',
  impact = 'medium',
  souvenir = '',
  eventDate = '',
  newsDate = '',
  idTitle = '',
}) {
  const normalizedDate = eventDate || date
  const eventTitle = String(title || '').trim()
  if (!normalizedDate || !eventTitle) return null

  return createCalendarEvent({
    id: `${source}-${code}-${eventType}-${normalizedDate}-${(idTitle || eventTitle).slice(0, 24)}`,
    date: normalizedDate,
    type: eventType,
    eventType,
    eventSubType,
    source,
    canonicalSource: source === 'mops-shareholder' ? 'MOPS announcement' : 'TaiwanStockNews',
    title: eventTitle,
    detail,
    predReason:
      source === 'mops-shareholder' ? 'MOPS 公告衍生事件' : 'FinMind TaiwanStockNews 衍生事件',
    catalystType,
    impact,
    link,
    marketSegment: 'calendar',
    stocks: code ? [code] : [],
    souvenir,
    ...(newsDate ? { newsDate } : {}),
  })
}

function parseNewsRowMeetingFacts(row, code, { today = new Date() } = {}) {
  const title = normalizeText(row?.title)
  const description = normalizeText(row?.description)
  const combinedText = `${title} ${description}`.trim()
  if (!combinedText) return null

  const newsAt = normalizeNewsTimestamp(row?.date) || `${resolveTaipeiDateKey(today)} 00:00:00`
  const newsDate = newsAt.slice(0, 10)
  const anchorDate = newsDate || today
  const souvenir = extractSouvenirText(combinedText)
  const hasShareholderAnnualKeyword = isAnnualShareholderText(combinedText)
  const hasShareholderExtraordinaryKeyword = isExtraordinaryShareholderText(combinedText)
  const hasShareholderKeyword = hasShareholderAnnualKeyword || hasShareholderExtraordinaryKeyword
  const hasConferenceKeyword = /法說會|法人說明會/u.test(combinedText)
  const hasInformationalKeyword = /紀念品|股東贈品|股東禮/u.test(combinedText)
  const companyName = OFFICIAL_SECURITY_NAMES.get(String(code || '').toUpperCase()) || ''
  const aliases = companyAliases(companyName)
  const toIso = (month, day, year) =>
    year != null
      ? formatIsoDate(year, month, day)
      : coerceMonthDayToIso(month, day, anchorDate) || ''
  const titlePrefix = companyName && !title.includes(companyName) ? `${companyName}(${code})` : code

  const findMeetingInfo = (kind) => {
    // Rules 2 & 3: if headline contains own company + meeting kind + change word in one
    // segment, emit a reminder notice only — never add, alter, or delete a meeting date.
    if (hasMeetingChangeNotice(title, { aliases, kind })) {
      return { action: 'notice', date: '' }
    }
    const directDate =
      readMeetingDate(title, { aliases, kind, toIso }) ||
      (description ? readMeetingDate(description, { aliases, kind, toIso }) : null)
    if (directDate) {
      return { action: 'schedule', date: directDate }
    }
    return null
  }

  return {
    title,
    description,
    combinedText,
    newsAt,
    newsDate,
    souvenir,
    hasShareholderKeyword,
    hasConferenceKeyword,
    hasInformationalKeyword,
    titlePrefix,
    conferenceInfo: hasConferenceKeyword ? findMeetingInfo('conference') : null,
    shareholderInfo: hasShareholderAnnualKeyword ? findMeetingInfo('shareholder') : null,
    shareholderExtraordinaryInfo: hasShareholderExtraordinaryKeyword
      ? findMeetingInfo('shareholder-extraordinary')
      : null,
  }
}

export function extractMeetingMentionsFromNewsRows(
  rows = [],
  code = '',
  { today = new Date(), qualityMode = readNewsSourceQualityMode(process.env) } = {}
) {
  const sourceRows = Array.isArray(rows) ? rows : []
  const filteredRows = shouldEnforceNewsSourceQuality(qualityMode)
    ? sourceRows.filter(
        (row) =>
          classifyNewsSource({
            url: row?.link,
            publisherUrl: row?.publisherUrl,
            source: row?.source || 'finmind-news',
            title: row?.title,
          }).tier !== 'hard'
      )
    : sourceRows
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  if (!normalizedCode) return []

  const mentions = []
  for (const row of filteredRows) {
    const facts = parseNewsRowMeetingFacts(row, normalizedCode, { today })
    if (!facts) continue
    const link = String(row?.link || '').trim()
    const detail = facts.description || facts.title
    const pushMention = (kind, info, includeSouvenir = false) => {
      if (!info) return
      const isNotice = info.action === 'notice'
      if (!isNotice && !info.date) return
      mentions.push({
        code: normalizedCode,
        kind,
        ...(isNotice ? { action: 'notice' } : {}),
        meetingDate: isNotice ? '' : info.date,
        newsAt: facts.newsAt,
        title: facts.title,
        ...(detail && detail !== facts.title ? { detail } : {}),
        link,
        ...(includeSouvenir && !isNotice && facts.souvenir ? { souvenir: facts.souvenir } : {}),
      })
    }
    pushMention('conference', facts.conferenceInfo, false)
    pushMention('shareholder', facts.shareholderInfo, true)
    pushMention('shareholder-extraordinary', facts.shareholderExtraordinaryInfo, true)
  }
  return mergeMeetingMentions([], mentions)
}

export function deriveEventsFromNewsRows(
  rows = [],
  code = '',
  {
    today = new Date(),
    rangeDays = 30,
    pastDays = 0,
    meetingsOnly = false,
    qualityMode = readNewsSourceQualityMode(process.env),
  } = {}
) {
  const windowStart = pastDays > 0 ? shiftDate(today, -pastDays) : today
  const endDate = shiftDate(today, rangeDays)
  const startDate = resolveTaipeiDateKey(today)
  const events = []
  const sourceRows = Array.isArray(rows) ? rows : []
  const filteredRows = shouldEnforceNewsSourceQuality(qualityMode)
    ? sourceRows.filter(
        (row) =>
          classifyNewsSource({
            url: row?.link,
            publisherUrl: row?.publisherUrl,
            source: row?.source || 'finmind-news',
            title: row?.title,
          }).tier !== 'hard'
      )
    : sourceRows
  const strategicPattern =
    /併購|收購|合併|策略聯盟|轉型|換將|董事長|總經理|執行長|主管|重大投資|擴產|減產|政策|法規|補助|關稅/u

  for (const row of filteredRows) {
    const facts = parseNewsRowMeetingFacts(row, code, { today })
    if (!facts) continue
    const {
      title,
      description,
      combinedText,
      newsDate,
      souvenir,
      hasShareholderKeyword,
      hasConferenceKeyword,
      hasInformationalKeyword,
      titlePrefix,
      conferenceInfo,
      shareholderInfo,
      shareholderExtraordinaryInfo,
    } = facts
    const hasStrategicKeyword = strategicPattern.test(combinedText)
    const conferenceDate = conferenceInfo?.action === 'notice' ? null : conferenceInfo?.date || null
    const shareholderDate =
      shareholderInfo?.action === 'notice' ? null : shareholderInfo?.date || null
    const shareholderExtraordinaryDate =
      shareholderExtraordinaryInfo?.action === 'notice'
        ? null
        : shareholderExtraordinaryInfo?.date || null
    let emittedMeeting = false

    if (conferenceDate && isIsoDateInWindow(conferenceDate, windowStart, endDate)) {
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          eventDate: conferenceDate,
          newsDate,
          title: `${resolveCompanyLabel(code)} 法說會`,
          idTitle: `${code} ${title}`.trim(),
          detail: description || title,
          link: String(row?.link || '').trim(),
          source: 'finmind-news',
          eventType: 'earnings',
          catalystType: 'conference',
          impact: 'high',
        })
      )
      emittedMeeting = true
    }

    if (shareholderDate && isIsoDateInWindow(shareholderDate, windowStart, endDate)) {
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          eventDate: shareholderDate,
          newsDate,
          title: `${titlePrefix} ${title}`.trim(),
          idTitle: `${code} ${title}`.trim(),
          detail: description || title,
          link: String(row?.link || '').trim(),
          source: 'finmind-news',
          eventType: 'shareholding-meeting',
          eventSubType: 'annual',
          catalystType: 'corporate',
          impact: souvenir ? 'medium' : 'high',
          souvenir,
        })
      )
      emittedMeeting = true
    }

    if (
      shareholderExtraordinaryDate &&
      isIsoDateInWindow(shareholderExtraordinaryDate, windowStart, endDate)
    ) {
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          eventDate: shareholderExtraordinaryDate,
          newsDate,
          title: `${titlePrefix} ${title}`.trim(),
          idTitle: `extraordinary-${code} ${title}`.trim(),
          detail: description || title,
          link: String(row?.link || '').trim(),
          source: 'finmind-news',
          eventType: 'shareholding-meeting',
          eventSubType: 'extraordinary',
          catalystType: 'corporate',
          impact: souvenir ? 'medium' : 'high',
          souvenir,
        })
      )
      emittedMeeting = true
    }

    if (
      !emittedMeeting &&
      !meetingsOnly &&
      hasShareholderKeyword &&
      hasInformationalKeyword &&
      newsDate &&
      isIsoDateInWindow(newsDate, startDate, endDate)
    ) {
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          title: `${titlePrefix} ${title}`.trim(),
          idTitle: `${code} ${title}`.trim(),
          detail: description || title,
          link: String(row?.link || '').trim(),
          source: 'finmind-news',
          eventType: 'informational',
          catalystType: 'corporate',
          impact: 'low',
          souvenir,
        })
      )
      emittedMeeting = true
    }

    if (meetingsOnly || emittedMeeting || hasConferenceKeyword || hasShareholderKeyword) {
      continue
    }

    if (hasInformationalKeyword) {
      if (!newsDate || !isIsoDateInWindow(newsDate, startDate, endDate)) continue
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          title: `${titlePrefix} ${title}`.trim(),
          idTitle: `${code} ${title}`.trim(),
          detail: description || title,
          link: String(row?.link || '').trim(),
          source: 'finmind-news',
          eventType: 'informational',
          catalystType: 'corporate',
          impact: 'low',
          souvenir,
        })
      )
      continue
    }

    if (!hasStrategicKeyword) continue
    if (!newsDate || !isIsoDateInWindow(newsDate, startDate, endDate)) continue

    events.push(
      buildDerivedFinMindEvent({
        code,
        date: newsDate,
        title: `${titlePrefix} ${title}`.trim(),
        idTitle: `${code} ${title}`.trim(),
        detail: description || title,
        link: String(row?.link || '').trim(),
        source: 'finmind-news',
        eventType: 'strategic',
        catalystType: /政策|法規|補助|關稅/u.test(combinedText) ? 'macro' : 'corporate',
        impact: 'high',
      })
    )
  }

  return events.filter(Boolean)
}

async function fetchFinMindDerivedEvents(
  stockCodes = [],
  {
    today = new Date(),
    rangeDays = 30,
    signal = null,
    maintenance = null,
    statusOut = null,
    mentionsOut = null,
  } = {}
) {
  const newsCodes = (Array.isArray(stockCodes) ? stockCodes : []).filter(
    (code) => !isWarrantCode(code) && !isEtfCode(code)
  )
  if (newsCodes.length === 0) {
    if (statusOut)
      Object.assign(statusOut, sourceStatusEntry('finmind-news', { status: 'empty', count: 0 }))
    return []
  }

  // FinMind TaiwanStockNews returns one calendar day per request; ask for today only
  // (historical 14-day meetings are recomputed from the daily snapshot's meetingMentions).
  const todayKey = formatDateForFinMind(today)
  let failed = 0
  let maint = 0
  const tasks = newsCodes.map(async (code) => {
    try {
      throwIfDetailAborted(signal)
      const rows = await queryFinMindDataset('news', {
        code,
        startDate: todayKey,
        endDate: todayKey,
        timeoutMs: 3000,
        signal,
      })
      throwIfDetailAborted(signal)
      if (Array.isArray(mentionsOut)) {
        mentionsOut.push(...extractMeetingMentionsFromNewsRows(rows, code, { today }))
      }
      return deriveEventsFromNewsRows(rows, code, { today, rangeDays })
    } catch (error) {
      if (isAbortError(error)) throw error
      if (maintenance?.note(error)) {
        maint += 1
        return []
      }
      failed += 1
      console.warn('[event-calendar] FinMind news derived events failed:', code, error?.message)
      return []
    }
  })

  const settled = await Promise.allSettled(tasks)
  const abortResult = settled.find(
    (result) => result.status === 'rejected' && isAbortError(result.reason)
  )
  if (abortResult) throw abortResult.reason
  const events = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  if (statusOut) {
    Object.assign(
      statusOut,
      sourceStatusEntry('finmind-news', {
        status: failed > 0 ? 'failed' : events.length > 0 ? 'ok' : 'empty',
        count: events.length,
        totalCount: newsCodes.length,
        ...(failed > 0
          ? {
              reason: `failed:${failed}/${newsCodes.length}`,
              failedCount: failed,
            }
          : maint > 0
            ? { reason: 'finmind-maintenance' }
            : {}),
      })
    )
  }
  return events
}

export async function fetchMopsDerivedEvents(
  today,
  rangeDays,
  stockCodes,
  req,
  { signal = null, maintenance = null } = {}
) {
  if (stockCodes.length === 0) return []

  const startDate = resolveTaipeiDateKey(today)
  const lookbackDays = Math.min(Math.max(rangeDays, 10), 21)
  const origin = resolveInternalApiOrigin(req)

  const tasks = Array.from({ length: lookbackDays }, async (_item, offset) => {
    throwIfDetailAborted(signal)
    const cursor = shiftDate(today, offset * -1)
    const dateKey = formatDate(cursor).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
    const params = new URLSearchParams({ date: formatDate(cursor), codes: stockCodes.join(',') })
    const dayEvents = []

    try {
      const response = await (req?.internalFetch ?? fetch)(
        `${origin}/api/mops-announcements?${params.toString()}`,
        {
          signal: mergeAbortSignals(signal, 3000),
          headers: buildInternalAuthHeaders(),
        }
      )
      throwIfDetailAborted(signal)
      if (!response.ok) {
        maintenance?.noteMops({ failed: true })
        return dayEvents
      }

      const payload = await response.json()
      // PD-8 R2: keep the child's own state — a MOPS failure and a FinMind maintenance refusal inside
      // /api/mops-announcements must reach this aggregate, not only its announcements
      maintenance?.noteMops({
        failed: payload?.fallbackReason === 'mops-failed',
        finmindMaintenance: payload?.finmindMaintenance || null,
      })
      for (const announcement of payload?.announcements || []) {
        const title = normalizeText(announcement?.title)
        const combinedText = `${title} ${announcement?.name || ''}`.trim()
        const code = normalizeText(announcement?.code)
        if (!code || !title) continue

        if (announcement?.type === 'conference') {
          const eventDate = extractIsoDateFromText(title, today)
          if (!eventDate || !isIsoDateInWindow(eventDate, today, shiftDate(today, rangeDays))) {
            continue
          }
          dayEvents.push(
            createCalendarEvent({
              id: `mops-conf-${code}-${eventDate.replace(/-/g, '')}`,
              date: eventDate,
              type: 'conference',
              eventType: 'earnings',
              source: 'mops',
              canonicalSource: 'MOPS announcement',
              title: `${resolveCompanyLabel(code, announcement?.name)} 法說會`,
              detail: title,
              stocks: [code],
              status: 'pending',
              pred: 'neutral',
              predReason: '法說會結果待觀察',
              catalystType: 'conference',
              impact: 'high',
              link: String(announcement?.link || '').trim() || MOPS_CONFERENCE_PAGE_URL,
              marketSegment: 'calendar',
            })
          )
          continue
        }

        if (announcement?.type === 'shareholder') {
          // The announcement day is not the meeting day: without a date in the title there is no event.
          const eventDate = extractIsoDateFromText(title, today)
          if (!eventDate || !isIsoDateInWindow(eventDate, today, shiftDate(today, rangeDays))) {
            continue
          }
          dayEvents.push(
            buildDerivedFinMindEvent({
              code,
              date: dateKey,
              eventDate,
              title: `${resolveCompanyLabel(code, announcement?.name)} 股東會`,
              detail: title,
              source: 'mops-shareholder',
              eventType: 'shareholding-meeting',
              catalystType: 'corporate',
              impact: extractSouvenirText(title) ? 'medium' : 'high',
              souvenir: extractSouvenirText(title),
              link: String(announcement?.link || '').trim(),
            })
          )
          continue
        }

        if (/紀念品/u.test(combinedText)) {
          dayEvents.push(
            buildDerivedFinMindEvent({
              code,
              date: dateKey,
              title: `${resolveCompanyLabel(code, announcement?.name)} ${title}`,
              detail: title,
              source: 'shareholder-announcement',
              eventType: 'informational',
              catalystType: 'corporate',
              impact: 'low',
              souvenir: extractSouvenirText(title),
              link: String(announcement?.link || '').trim(),
            })
          )
          continue
        }

        if (
          /(併購|收購|合併|轉型|換將|董事長|總經理|執行長|重大投資|政策|法規|補助)/u.test(title)
        ) {
          if (!isIsoDateInWindow(dateKey, startDate, shiftDate(today, rangeDays))) continue
          dayEvents.push(
            buildDerivedFinMindEvent({
              code,
              date: dateKey,
              title: `${resolveCompanyLabel(code, announcement?.name)} ${title}`,
              detail: title,
              source: 'mops-shareholder',
              eventType: 'strategic',
              catalystType: /(政策|法規|補助)/u.test(title) ? 'macro' : 'corporate',
              impact: 'high',
              link: String(announcement?.link || '').trim(),
            })
          )
        }
      }
    } catch (error) {
      if (isAbortError(error)) throw error
      // Best effort fallback only; the failure is still counted for the aggregate's source status.
      maintenance?.noteMops({ failed: true })
    }

    return dayEvents
  })

  const settled = await Promise.allSettled(tasks)
  const abortResult = settled.find(
    (result) => result.status === 'rejected' && isAbortError(result.reason)
  )
  if (abortResult) throw abortResult.reason
  return settled
    .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
    .filter(Boolean)
}

export function buildMofTradeReleaseEvents(html, today, rangeDays) {
  const parsed = parseMofNextTradeRelease(html)
  if (!parsed?.nextReleaseDate) return []
  const endDate = shiftDate(today, rangeDays)
  if (!isIsoDateInWindow(parsed.nextReleaseDate, today, endDate)) return []

  return [
    createCalendarEvent({
      id: `mof-export-${parsed.nextReleaseDate}`,
      date: parsed.nextReleaseDate,
      time: parsed.nextReleaseTime || '16:00',
      type: 'macro',
      source: 'mof-calendar',
      title: '財政部出口統計公布',
      detail: '出口數字一更新，電子鏈、航運與景氣循環股通常會很快被重新定價。',
      predReason: '財政部海關進出口貿易初步統計之下次發布日期',
      catalystType: 'macro',
      impact: 'high',
      link: MOF_TRADE_NEWS_URL,
      marketSegment: 'macro',
    }),
  ].filter(Boolean)
}

async function fetchMofTradeReleaseEvents(today, rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(MOF_TRADE_NEWS_URL, 3500, signal)
    if (!parseMofNextTradeRelease(html)?.nextReleaseDate) throw new Error('unexpected_page')
    const events = buildMofTradeReleaseEvents(html, today, rangeDays)
    return {
      events,
      status: events.length > 0 ? 'ok' : 'empty',
      count: events.length,
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('MOF trade release fetch error:', error.message)
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: toSafeSourceErrorReason(error),
    }
  }
}

async function fetchDgbasMacroSource(today, rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(DGBAS_RELEASE_CALENDAR_URL, 3500, signal)
    const vueMeta = extractStatCalendarMeta(html)
    const cpiTimedatas = extractStatCalendarTimedatas(html, '消費者物價指數')
    if (
      !vueMeta ||
      cpiTimedatas.length === 0 ||
      (countStatCalendarEntries(cpiTimedatas) > 0 &&
        !hasValidStatCalendarEntry(cpiTimedatas, vueMeta))
    ) {
      throw new Error('unexpected_page')
    }
    const events = buildDgbasMacroCalendarEvents(html, { today, rangeDays })
    const missingGdpTable = [DGBAS_GDP_ADVANCE_TABLE, DGBAS_GDP_FINAL_TABLE].some(
      (name) => extractStatCalendarTimedatas(html, name).length === 0
    )
    return {
      events,
      status: missingGdpTable ? 'failed' : events.length > 0 ? 'ok' : 'empty',
      count: events.length,
      ...(missingGdpTable ? { reason: 'fetch_failed' } : {}),
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('DGBAS calendar fetch error:', error.message)
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: toSafeSourceErrorReason(error),
    }
  }
}

function buildMopsSourceStatus(mopsMeta, eventCount) {
  if (!mopsMeta || mopsMeta.days === 0) {
    return sourceStatusEntry('mops', { status: 'empty', count: eventCount })
  }
  const pureMaintenance =
    mopsMeta.failedDays === 0 &&
    mopsMeta.finmindMaintenanceDays === mopsMeta.days &&
    mopsMeta.days > 0
  const status =
    eventCount > 0 ? 'ok' : mopsMeta.failedDays > 0 && !pureMaintenance ? 'failed' : 'empty'
  return {
    ...sourceStatusEntry('mops', {
      status,
      count: eventCount,
      ...(mopsMeta.failedDays > 0
        ? { reason: `failed_days:${mopsMeta.failedDays}/${mopsMeta.days}` }
        : {}),
    }),
    days: mopsMeta.days,
    failedDays: mopsMeta.failedDays,
    finmindMaintenanceDays: mopsMeta.finmindMaintenanceDays,
  }
}

function buildLocalSourceStatuses(
  revenueEvents,
  fixedEvents,
  dividendSeasonEvents,
  { uncoveredHolidayYears = [] } = {}
) {
  const holidayCount = fixedEvents.filter((event) => event?.source === 'market-holidays').length
  const otherFixedCount = fixedEvents.length - holidayCount
  return {
    'revenue-calendar': sourceStatusEntry('revenue-calendar', {
      status: revenueEvents.length > 0 ? 'ok' : 'empty',
      count: revenueEvents.length,
    }),
    'fixed-calendar': sourceStatusEntry('fixed-calendar', {
      status: otherFixedCount > 0 ? 'ok' : 'empty',
      count: otherFixedCount,
    }),
    'market-holidays': {
      ...sourceStatusEntry('market-holidays', {
        status: holidayCount > 0 ? 'ok' : 'empty',
        count: holidayCount,
      }),
      ...(uncoveredHolidayYears.length > 0 ? { uncoveredYears: uncoveredHolidayYears } : {}),
    },
    'dividend-season': sourceStatusEntry('dividend-season', {
      status: dividendSeasonEvents.length > 0 ? 'ok' : 'empty',
      count: dividendSeasonEvents.length,
    }),
  }
}

function buildSourcesListFromStatus(sourceStatus = {}) {
  const active = []
  for (const [key, entry] of Object.entries(sourceStatus)) {
    if (LOCAL_SOURCE_KEYS.has(key)) {
      if (key !== 'market-holidays') active.push(key)
      else if (entry?.count > 0) active.push(key)
      continue
    }
    if (entry?.count > 0) {
      active.push(key)
      if ((key === 'cbc-board' || key === 'cbc-fx') && !active.includes('cbc-calendar')) {
        active.push('cbc-calendar')
      }
    }
  }
  return active
}

function getSettledSourceResult(result, sourceKey) {
  if (result?.status === 'fulfilled' && result.value && Array.isArray(result.value.events)) {
    return result.value
  }
  return {
    events: [],
    status: 'failed',
    count: 0,
    reason: toSafeSourceErrorReason(result?.reason),
    label: EVENT_SOURCE_LABELS[sourceKey] || sourceKey,
  }
}

function throwOnSettledAbort(results = []) {
  const abortResult = results.find(
    (result) => result.status === 'rejected' && isAbortError(result.reason)
  )
  if (abortResult) throw abortResult.reason
}

function getSettledEvents(result) {
  return result?.status === 'fulfilled' && Array.isArray(result.value) ? result.value : []
}

export async function collectFullCalendarEvents({
  today = new Date(),
  rangeDays = 30,
  stockCodes = [],
  req = null,
  signal = null,
  dataDir = '',
  skipFixed = false,
  skipFinMindNews = false,
  maintenance = createFinMindMaintenanceTracker(),
} = {}) {
  const fixedLookaheadDays = Math.max(rangeDays, FIXED_EVENT_LOOKAHEAD_DAYS)
  const revenueEvents = generateRevenueAnnouncementEvents(today, rangeDays, stockCodes)
  const fixedEvents = skipFixed ? [] : generateFixedCalendarEvents(today, fixedLookaheadDays)
  const dividendSeasonEvents = generateDividendSeasonEvents(today, fixedLookaheadDays, stockCodes)
  const finmindNewsStatus = sourceStatusEntry('finmind-news', { status: 'empty', count: 0 })

  const settled = await Promise.allSettled([
    fetchDgbasMacroSource(today, fixedLookaheadDays, { signal }),
    fetchCbcBoardMeetingEvents(today, fixedLookaheadDays, { signal }),
    fetchCbcPressSources(today, fixedLookaheadDays, { signal }),
    fetchFscAnnouncementEvents(today, fixedLookaheadDays, { signal }),
    fetchTwseExRightsEvents(today, fixedLookaheadDays, stockCodes, { signal }),
    loadPreannouncementCalendarEvents({
      today,
      rangeDays: fixedLookaheadDays,
      stockCodes,
      dataDir,
    }),
    fetchFinMindDividendEvents(today, fixedLookaheadDays, stockCodes, { signal, maintenance }),
    fetchMofTradeReleaseEvents(today, fixedLookaheadDays, { signal }),
    skipFinMindNews
      ? Promise.resolve([])
      : fetchFinMindDerivedEvents(stockCodes, {
          today,
          rangeDays,
          signal,
          maintenance,
          statusOut: finmindNewsStatus,
        }),
    req
      ? fetchMopsDerivedEvents(today, rangeDays, stockCodes, req, { signal, maintenance })
      : Promise.resolve([]),
  ])
  throwOnSettledAbort(settled)
  throwIfDetailAborted(signal)

  const dgbasRes = getSettledSourceResult(settled[0], 'dgbas-calendar')
  const cbcBoardRes = getSettledSourceResult(settled[1], 'cbc-board')
  const cbcPressRes =
    settled[2]?.status === 'fulfilled' && settled[2].value
      ? settled[2].value
      : {
          news: {
            events: [],
            status: 'failed',
            count: 0,
            reason: toSafeSourceErrorReason(settled[2]?.reason),
          },
          fx: {
            events: [],
            status: 'failed',
            count: 0,
            reason: toSafeSourceErrorReason(settled[2]?.reason),
          },
        }
  const fscRes = getSettledSourceResult(settled[3], 'fsc-rss')
  const twseRes = getSettledSourceResult(settled[4], 'twse-ex-rights')
  const preannRes = getSettledSourceResult(settled[5], 'preannouncements')
  const fmDivRes =
    settled[6]?.status === 'fulfilled' && settled[6].value
      ? settled[6].value
      : {
          dividendEvents: [],
          capitalReductionEvents: [],
          dividendStatus: sourceStatusEntry('finmind-dividend', {
            status: 'failed',
            count: 0,
            reason: toSafeSourceErrorReason(settled[6]?.reason),
          }),
          capitalReductionStatus: sourceStatusEntry('finmind-capital-reduction', {
            status: 'failed',
            count: 0,
            reason: toSafeSourceErrorReason(settled[6]?.reason),
          }),
        }
  const mofRes = getSettledSourceResult(settled[7], 'mof-calendar')
  const finmindDerivedEvents = getSettledEvents(settled[8])
  // In full/detail HTTP mode (with req), still query MOPS and record real day/failure outcomes.
  // Daily cron (no req) and fast=1 have no HTTP context and explicitly report not_checked.
  const mopsDerivedEvents = getSettledEvents(settled[9])
  const uncoveredHolidayYears = findUncoveredHolidayYears(today, fixedLookaheadDays)
  // Prefer official MOPS conference schedules when both MOPS and FinMind news saw the same (date, code).
  const mopsConferenceKeys = new Set()
  for (const event of mopsDerivedEvents) {
    const date = String(event?.eventDate || event?.date || '').slice(0, 10)
    if (!date) continue
    for (const code of Array.isArray(event?.stocks) ? event.stocks : []) {
      const normalized = String(code || '')
        .trim()
        .toUpperCase()
      if (normalized) mopsConferenceKeys.add(`${date}:${normalized}`)
    }
  }
  const filteredFinmindDerivedEvents = finmindDerivedEvents.filter((event) => {
    if (event?.catalystType !== 'conference') return true
    const date = String(event?.eventDate || event?.date || '').slice(0, 10)
    const code = String(event?.stocks?.[0] || '')
      .trim()
      .toUpperCase()
    return !(date && code && mopsConferenceKeys.has(`${date}:${code}`))
  })

  const allEvents = [
    ...revenueEvents,
    ...fixedEvents,
    ...dgbasRes.events,
    ...cbcBoardRes.events,
    ...cbcPressRes.fx.events,
    ...cbcPressRes.news.events,
    ...fscRes.events,
    ...twseRes.events,
    ...preannRes.events,
    ...fmDivRes.dividendEvents,
    ...fmDivRes.capitalReductionEvents,
    ...mofRes.events,
    ...dividendSeasonEvents,
    ...filteredFinmindDerivedEvents,
    ...mopsDerivedEvents,
  ]

  const maintenancePayload = maintenance.payload()
  const sourceStatus = {
    ...buildLocalSourceStatuses(revenueEvents, fixedEvents, dividendSeasonEvents, {
      uncoveredHolidayYears,
    }),
    'dgbas-calendar': sourceStatusEntry('dgbas-calendar', dgbasRes),
    'cbc-board': sourceStatusEntry('cbc-board', cbcBoardRes),
    'cbc-fx': sourceStatusEntry('cbc-fx', cbcPressRes.fx),
    'cbc-news': sourceStatusEntry('cbc-news', cbcPressRes.news),
    'fsc-rss': sourceStatusEntry('fsc-rss', fscRes),
    'twse-ex-rights': sourceStatusEntry('twse-ex-rights', twseRes),
    preannouncements: sourceStatusEntry('preannouncements', preannRes),
    'finmind-dividend': fmDivRes.dividendStatus,
    'finmind-capital-reduction': fmDivRes.capitalReductionStatus,
    'mof-calendar': sourceStatusEntry('mof-calendar', mofRes),
    ...(skipFinMindNews ? {} : { 'finmind-news': finmindNewsStatus }),
    mops: req
      ? buildMopsSourceStatus(maintenancePayload.sourceStatus?.mops, mopsDerivedEvents.length)
      : {
          ...sourceStatusEntry('mops', { status: 'not_checked', count: 0 }),
          link: MOPS_CONFERENCE_PAGE_URL,
        },
  }

  return {
    events: allEvents,
    revenueEvents,
    fixedEvents,
    dividendSeasonEvents,
    finmindDerivedEvents,
    mopsDerivedEvents,
    sourceStatus,
    sources: buildSourcesListFromStatus(sourceStatus),
    maintenancePayload,
  }
}

function addGeneratedMetadata(events = [], generatedAt = new Date().toISOString()) {
  return dedupeCalendarEvents(events)
    .map((event) => ({
      ...event,
      eventDate: event?.eventDate || event?.date || null,
      sourceUpdatedAt: String(event?.sourceUpdatedAt || generatedAt).trim() || generatedAt,
    }))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
}

async function buildDetailCalendarPayload(req, { code, rangeDays, signal }) {
  const today = new Date()
  const generatedAt = new Date().toISOString()
  const stockCodes = [code]
  const maintenance = createFinMindMaintenanceTracker()

  throwIfDetailAborted(signal)
  const bundle = await collectFullCalendarEvents({
    today,
    rangeDays,
    stockCodes,
    req,
    signal,
    maintenance,
  })
  throwIfDetailAborted(signal)

  const dedupedEvents = addGeneratedMetadata(bundle.events, generatedAt)
  const finmindNewsEventCount = bundle.finmindDerivedEvents.length
  const { sourceStatus: _ignoredMopsStatus, ...maintenanceFlags } = bundle.maintenancePayload

  return {
    success: true,
    events: dedupedEvents,
    mode: 'detail',
    detail: true,
    code,
    rangeDays,
    coverage: {
      byCode: {
        [code]: {
          // PD-8: an empty list during FinMind maintenance is not "FinMind has no news"
          emptyReason:
            finmindNewsEventCount > 0
              ? null
              : maintenance.hit
                ? FINMIND_MAINTENANCE_REASON
                : 'no-finmind-news',
          finmindNewsEventCount,
        },
      },
    },
    ...maintenanceFlags,
    sourceStatus: bundle.sourceStatus,
    sources: bundle.sources,
    generatedAt,
  }
}

export async function runDetailCalendarRequest(req, res, { code, rangeDays }) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) {
    return res.status(400).json({ error: 'detail calendar requires one code' })
  }

  const cacheKey = `event-calendar-detail-v1:${todayTpeKey()}:${normalizedCode}:${rangeDays}`
  const cached = getCachedResponse(cacheKey)
  if (cached) return res.status(200).json(cached)

  const controller = new AbortController()
  let responseCommitted = false
  req.on?.('aborted', () => controller.abort())
  res.on?.('close', () => {
    if (!responseCommitted) controller.abort()
  })

  try {
    const payload = await runDetailLimited(
      cacheKey,
      async () => {
        throwIfDetailAborted(controller.signal)
        const built = await buildDetailCalendarPayload(req, {
          code: normalizedCode,
          rangeDays,
          signal: controller.signal,
        })
        throwIfDetailAborted(controller.signal)
        return built
      },
      controller.signal
    )

    throwIfDetailAborted(controller.signal)
    // PD-8: a payload shaped by FinMind maintenance is not cached for the day; 07:00 must refetch
    if (payload?.success === true && Array.isArray(payload.events) && !payload.finmindMaintenance) {
      setCachedResponse(cacheKey, payload, DETAIL_CACHE_TTL_SECONDS)
    }
    responseCommitted = true
    return res.status(200).json(payload)
  } catch (error) {
    if (isAbortError(error)) {
      responseCommitted = true
      return res.status(499).json({ error: 'detail request aborted' })
    }
    throw error
  }
}

// Same shape as `chips-overview`'s MAX_CODES_PER_REQUEST/413. The UI already sends
// at most DEFAULT_EVENT_CALENDAR_BATCH_SIZE=5 per call, so this is headroom, not a
// product limit.
export const MAX_EVENT_CALENDAR_CODES = 32

/**
 * Split, trim and de-duplicate the requested codes, preserving first-seen order.
 *
 * De-duplication is the load-bearing half. Every item became its own FinMind
 * request (news in fast mode; news + dividend + capital-reduction in full mode),
 * and nothing collapsed repeats — so `codes=2330,2330,…` × 40 turned one stock
 * into 40 fetches against the shared 1600-token governor bucket.
 *
 * Deliberately NOT format-validated: TW instrument codes span warrants, DRs and
 * ETFs with suffix shapes this handler has no authority to enumerate, and a
 * wrong pattern would silently drop real holdings. The cap plus de-duplication
 * already bounds the amplification; rejecting unknown shapes does not.
 */
export function parseRequestedCodes(codes) {
  if (!codes) return []
  const seen = new Set()
  const result = []
  for (const raw of String(codes).split(',')) {
    const code = raw.trim()
    if (!code || seen.has(code)) continue
    seen.add(code)
    result.push(code)
  }
  return result
}

export function isWarrantCode(code) {
  return /^(?:0[3-8]|7[0-3])\d{4}[A-Z]?$/i.test(String(code || '').trim())
}

export function isEtfCode(code) {
  return /^00\d{2,4}[A-Z]?$/i.test(String(code || '').trim())
}

export async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const { codes, range = '30', fast = '', detail = '' } = req.query
  const stockCodes = parseRequestedCodes(codes)
  if (stockCodes.length > MAX_EVENT_CALENDAR_CODES) {
    return res.status(413).json({ error: `too many codes (max ${MAX_EVENT_CALENDAR_CODES})` })
  }
  const rangeDays = Math.min(parseInt(range) || 30, 90)
  const fastMode = fast === '1' || fast === 'true'
  if (detail === '1' || detail === 'true') {
    return runDetailCalendarRequest(req, res, { code: stockCodes[0] || '', rangeDays })
  }
  const fixedLookaheadDays = Math.max(rangeDays, FIXED_EVENT_LOOKAHEAD_DAYS)

  try {
    const today = new Date()
    const generatedAt = new Date().toISOString()

    if (fastMode) {
      const maintenance = createFinMindMaintenanceTracker()
      const revenueEvents = generateRevenueAnnouncementEvents(today, rangeDays, stockCodes)
      const fixedEvents = generateFixedCalendarEvents(today, fixedLookaheadDays)
      const dividendSeasonEvents = generateDividendSeasonEvents(
        today,
        fixedLookaheadDays,
        stockCodes
      )
      const finmindNewsStatus = sourceStatusEntry('finmind-news', { status: 'empty', count: 0 })
      const liveMentions = []
      const [finmindSettled, snapshotSettled] = await Promise.allSettled([
        fetchFinMindDerivedEvents(stockCodes, {
          today,
          rangeDays,
          maintenance,
          statusOut: finmindNewsStatus,
          mentionsOut: liveMentions,
        }),
        readDailyEventsSnapshot().catch(() => null),
      ])
      const finmindDerivedEvents = getSettledEvents(finmindSettled)
      const snapshot =
        snapshotSettled.status === 'fulfilled' && snapshotSettled.value
          ? snapshotSettled.value
          : null
      const codeSet = new Set(stockCodes.map((c) => c.toUpperCase()))
      const endDate = shiftDate(today, fixedLookaheadDays)
      const snapshotGeneratedAt = String(snapshot?.generatedAt || '').trim()
      const snapshotDate = snapshotGeneratedAt
        ? resolveTaipeiDateKey(new Date(snapshotGeneratedAt))
        : ''
      const expectedTradingDay = resolveLatestCompletedTradingDayKey(today)
      const snapshotStatus =
        snapshot?.sourceStatus && typeof snapshot.sourceStatus === 'object'
          ? snapshot.sourceStatus
          : {}
      const hasValidSnapshotStatus = Object.keys(snapshotStatus).length > 0
      const snapshotHasMeetingMentions = hasPersistedMeetingMentions(snapshot)
      const snapshotNewsFailedCount = Math.max(
        0,
        Math.trunc(
          toNullableNumber(snapshotStatus['finmind-news']?.failedCount) ??
            toNullableNumber(snapshot?.stats?.finmindFailed) ??
            0
        )
      )
      const dailySnapshot =
        !snapshot || !snapshotDate || !hasValidSnapshotStatus
          ? { status: 'missing', snapshotDate: null, expectedTradingDay }
          : snapshotDate < expectedTradingDay
            ? {
                status: 'stale',
                snapshotDate,
                expectedTradingDay,
                ...(snapshotHasMeetingMentions ? { hasMeetingMentions: true } : {}),
              }
            : {
                status: 'fresh',
                snapshotDate,
                expectedTradingDay,
                ...(snapshotHasMeetingMentions ? { hasMeetingMentions: true } : {}),
              }
      const todayKey = resolveTaipeiDateKey(today)
      const pastMeetingWindowStart = shiftDate(today, -MEETING_RETENTION_PAST_DAYS)
      const snapshotEvents = (Array.isArray(snapshot?.events) ? snapshot.events : [])
        .filter((event) => {
          const eventDate = event?.eventDate || event?.date
          const isMeeting = isDerivedMeetingEvent(event)
          const windowStart = isMeeting ? pastMeetingWindowStart : today
          if (!isIsoDateInWindow(eventDate, windowStart, endDate)) return false
          const eventStocks = Array.isArray(event?.stocks) ? event.stocks : []
          if (eventStocks.length === 0) return true
          if (codeSet.size === 0) return false
          return eventStocks.some((entry) => {
            const match = String(entry || '')
              .toUpperCase()
              .match(/\d{4,6}[A-Z]?L?/)
            return match && codeSet.has(match[0])
          })
        })
        .map((event) => {
          const withUpdatedAt = {
            ...event,
            // Keep the daily snapshot's real generation time so stale data never looks fresh.
            sourceUpdatedAt: snapshotGeneratedAt || event?.sourceUpdatedAt || null,
          }
          return isDerivedMeetingEvent(withUpdatedAt)
            ? closePastMeetingEvent(withUpdatedAt, todayKey)
            : withUpdatedAt
        })

      const snapshotOtherEvents = snapshotEvents.filter((event) => !isDerivedMeetingEvent(event))
      const liveOtherEvents = finmindDerivedEvents.filter((event) => !isDerivedMeetingEvent(event))
      const snapshotMentions = readMeetingMentions(snapshot).filter(
        (m) => codeSet.size > 0 && codeSet.has(m.code)
      )
      const mergedMeetings = projectMeetingsFromMentions(
        mergeMeetingMentions(snapshotMentions, liveMentions),
        {
          todayKey,
          retainPastDays: MEETING_RETENTION_PAST_DAYS,
          lookaheadDays: fixedLookaheadDays,
        }
      ).map((event) =>
        snapshotGeneratedAt ? { ...event, sourceUpdatedAt: snapshotGeneratedAt } : event
      )

      const uncoveredHolidayYears = findUncoveredHolidayYears(today, fixedLookaheadDays)
      const mergedFinMindNewsStatus =
        snapshotNewsFailedCount > 0
          ? { ...finmindNewsStatus, snapshotFailedCount: snapshotNewsFailedCount }
          : finmindNewsStatus
      const baseMopsStatus =
        snapshotStatus.mops && typeof snapshotStatus.mops === 'object'
          ? snapshotStatus.mops
          : {
              ...sourceStatusEntry('mops', { status: 'not_checked', count: 0 }),
              link: MOPS_CONFERENCE_PAGE_URL,
            }
      const sourceStatus = {
        ...snapshotStatus,
        ...buildLocalSourceStatuses(revenueEvents, fixedEvents, dividendSeasonEvents, {
          uncoveredHolidayYears,
        }),
        'finmind-news': mergedFinMindNewsStatus,
        mops: snapshotHasMeetingMentions
          ? { ...baseMopsStatus, meetingsFromNews: true }
          : baseMopsStatus,
      }
      const snapshotCodeSet = Array.isArray(snapshot?.stockCodes)
        ? new Set(
            snapshot.stockCodes
              .map((c) =>
                String(c || '')
                  .trim()
                  .toUpperCase()
              )
              .filter(Boolean)
          )
        : null
      const uncheckedDividendCodes = snapshotCodeSet
        ? stockCodes
            .map((c) =>
              String(c || '')
                .trim()
                .toUpperCase()
            )
            .filter((c) => c && !isWarrantCode(c) && !snapshotCodeSet.has(c))
        : []

      const dedupedEvents = addGeneratedMetadata(
        [
          ...revenueEvents,
          ...fixedEvents,
          ...dividendSeasonEvents,
          ...snapshotOtherEvents,
          ...mergedMeetings,
          ...liveOtherEvents,
        ],
        generatedAt
      )
      const { sourceStatus: _ignoredMopsStatus, ...maintenanceFlags } = maintenance.payload()

      return res.status(200).json({
        success: true,
        events: dedupedEvents,
        mode: 'fast',
        sources: buildSourcesListFromStatus(sourceStatus),
        sourceStatus,
        dailySnapshot,
        snapshotDate: dailySnapshot.snapshotDate,
        uncheckedDividendCodes,
        ...maintenanceFlags,
        generatedAt,
      })
    }

    const maintenance = createFinMindMaintenanceTracker()
    const bundle = await collectFullCalendarEvents({
      today,
      rangeDays,
      stockCodes,
      req,
      maintenance,
    })
    const dedupedEvents = addGeneratedMetadata(bundle.events, generatedAt)
    const { sourceStatus: _ignoredMopsStatus, ...maintenanceFlags } = bundle.maintenancePayload

    return res.status(200).json({
      success: true,
      events: dedupedEvents,
      mode: 'full',
      sources: bundle.sources,
      sourceStatus: bundle.sourceStatus,
      ...maintenanceFlags,
      generatedAt,
    })
  } catch (error) {
    console.error('Event calendar error:', error)
    return res.status(500).json({ error: error.message })
  }
}

function resolveTaipeiDateKey(value) {
  const direct = normalizeTradingDayKey(value)
  if (direct) return direct
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : todayTpeKey(date)
}

function addDateOnlyDays(value, days) {
  const key = resolveTaipeiDateKey(value)
  const offset = Number(days)
  if (!key || !Number.isFinite(offset)) return null
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + Math.trunc(offset)))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate()
  ).padStart(2, '0')}`
}

function formatDateOnly(year, month, day) {
  return normalizeTradingDayKey(
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  )
}

// 輔助函數：比較台北 date-only key，不混入時刻或 UTC calendar day。
export function isDateInRange(dateStr, today, endDate) {
  const dStr = normalizeTradingDayKey(parseRocDateString(dateStr) || dateStr)
  const todayStr = resolveTaipeiDateKey(today)
  const endStr = resolveTaipeiDateKey(endDate)
  return Boolean(dStr && todayStr && endStr && dStr >= todayStr && dStr <= endStr)
}

// ── 月營收公布日 ──
// 依據：
// - 2027/01 春節展延（2/15、保險最晚 2/19）：證期局 2026-12-03 新聞稿
//   「延長公開發行公司116年1月份營運情形之公告申報期限」
//   https://www.sfb.gov.tw/ch/home.jsp?id=95&parentpath=0,2&mcustomize=news_view.jsp&dataserno=202612030003&dtable=News
// - 保險業及具保險子公司之公司每月最晚 15 號：
//   「公開發行公司財務報告及營運情形公告申報特殊適用範圍辦法」第 3 條第 5 款
//   https://law.fsc.gov.tw/LawContent.aspx?id=GL000593
// 原文為「因作業時間確有不及……得延長至」，故 15 號／19 號為最晚期限。
const REVENUE_DEADLINE_OVERRIDES = Object.freeze({
  '2027/01': Object.freeze({
    deadline: '2027-02-15',
    insuranceDeadline: '2027-02-19',
    reason: '春節展延',
  }),
})

export function generateRevenueAnnouncementEvents(today, rangeDays, stockCodes = []) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endKey = addDateOnlyDays(todayKey, rangeDays)
  if (!todayKey || !endKey || endKey < todayKey) return events
  let [year, month] = todayKey.split('-').map((part) => Number.parseInt(part, 10))
  const eligibleStockCodes = (Array.isArray(stockCodes) ? stockCodes : []).filter((code) =>
    isMonthlyRevenueEligibleCode(code)
  )
  const holdingSummary = formatHoldingSummary(eligibleStockCodes)

  while (formatDateOnly(year, month, 1) <= endKey) {
    const previousMonth = new Date(Date.UTC(year, month - 2, 1))
    const monthLabel = `${previousMonth.getUTCFullYear()}/${String(
      previousMonth.getUTCMonth() + 1
    ).padStart(2, '0')}`
    const override = REVENUE_DEADLINE_OVERRIDES[monthLabel] || null
    // 每月 10 號是月營收公布法定截止日；遇週末或國定假日順延至次一營業日。
    const nominalDeadline = formatDateOnly(year, month, 10)
    const actualDeadline = override
      ? override.deadline
      : resolveNextTaiwanBusinessDay(nominalDeadline, {
          treatSettlementOnlyAsClosed: false,
        })
    if (actualDeadline && actualDeadline >= todayKey && actualDeadline <= endKey) {
      const nominalInsuranceDeadline = formatDateOnly(year, month, 15)
      const insuranceDeadline = override
        ? override.insuranceDeadline
        : resolveNextTaiwanBusinessDay(nominalInsuranceDeadline, {
            treatSettlementOnlyAsClosed: false,
          })
      const [, actMonth, actDay] = actualDeadline
        .split('-')
        .map((part) => Number.parseInt(part, 10))
      const [, insMonth, insDay] = insuranceDeadline
        .split('-')
        .map((part) => Number.parseInt(part, 10))
      const rolled = actualDeadline !== nominalDeadline
      const insuranceNote = `保險業和有保險子公司的公司最晚 ${insMonth}/${insDay}`
      const febCaveat = month === 2 && !override ? '（如遇春節專案展延以主管機關公告為準）' : ''
      const title = override
        ? `${actMonth}/${actDay} 公布截止｜${monthLabel} 月營收（${override.reason}）`
        : rolled
          ? `${actMonth}/${actDay} 公布截止｜${monthLabel} 月營收（遇假日順延）`
          : `${month}/10 公布｜${monthLabel} 月營收`
      const leadDetail = override
        ? `原定 ${month}/10，因春節延到 ${actMonth}/${actDay}（金管會公告）`
        : rolled
          ? `原定 ${month}/10，遇假日順延至 ${actMonth}/${actDay} 公布截止${febCaveat}`
          : `上市櫃公司 ${monthLabel} 月營收公布截止${febCaveat}`
      const baseDetail = `${leadDetail}；${insuranceNote}`

      events.push({
        id: `rev-${actualDeadline}`,
        date: actualDeadline,
        eventDate: actualDeadline,
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title,
        detail: holdingSummary ? `${baseDetail} · 關注：${holdingSummary}` : baseDetail,
        stocks: eligibleStockCodes,
        status: 'pending',
        pred: 'neutral',
        predReason: '月營收是基本面追蹤的定期事件',
        catalystType: 'earnings',
        impact: 'medium',
        link: MOPS_REVENUE_PAGE_URL,
      })
    }
    month += 1
    if (month > 12) {
      year += 1
      month = 1
    }
  }
  return events
}

// ── 固定行事曆（FOMC、財報季、台股休市日） ──
function generateFixedCalendarEvents(today, rangeDays) {
  return buildFixedCalendarEvents(resolveTaipeiDateKey(today), rangeDays)
}

// ── 除權息旺季提醒 ──
export function generateDividendSeasonEvents(today, rangeDays, stockCodes = []) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endKey = addDateOnlyDays(todayKey, rangeDays)
  if (!todayKey || !endKey || endKey < todayKey) return events
  const startYear = Number.parseInt(todayKey.slice(0, 4), 10)
  const endYear = Number.parseInt(endKey.slice(0, 4), 10)
  const holdingSummary = formatHoldingSummary(stockCodes)

  for (let year = startYear; year <= endYear; year += 1) {
    const divStart = `${year}-07-01`
    if (divStart >= todayKey && divStart <= endKey) {
      events.push({
        id: `div-season-${year}`,
        date: divStart,
        eventDate: divStart,
        type: 'dividend',
        eventType: 'ex-dividend',
        source: 'auto-calendar',
        title: `${year} 除權息旺季開始`,
        detail: holdingSummary
          ? `7-8 月為台股除權息旺季，關注 ${holdingSummary} 的除權息日程與填息表現`
          : '7-8 月為台股除權息旺季，留意高股息股填息表現',
        stocks: stockCodes,
        status: 'pending',
        pred: 'neutral',
        predReason: '除權息旺季，需個別評估填息機率',
        catalystType: 'dividend',
        impact: 'medium',
        link: TWSE_EX_RIGHTS_PAGE_URL,
      })
    }
  }
  return events
}

// ── MOPS 法說會事件 ──
export const MOPS_CONFERENCE_FORWARD_DAYS = 30
export const MOPS_CONFERENCE_BACKWARD_DAYS = 30
export async function fetchMopsConferenceEvents(
  today,
  rangeDays,
  stockCodes,
  req,
  { maintenance = null, onDayOutcome = null } = {}
) {
  if (stockCodes.length === 0) return []

  const todayIso = resolveTaipeiDateKey(today)
  const forward = (() => {
    if (rangeDays === 0) return 0
    const numeric = Number(rangeDays)
    if (!Number.isFinite(numeric)) return MOPS_CONFERENCE_FORWARD_DAYS
    return Math.min(Math.max(numeric, 1), MOPS_CONFERENCE_FORWARD_DAYS)
  })()
  const backward = MOPS_CONFERENCE_BACKWARD_DAYS
  const totalDays = backward + forward
  if (totalDays === 0) return []

  const tasks = Array.from({ length: totalDays }, async (_item, idx) => {
    const offset = idx - backward // -backward .. forward-1
    const d = shiftDate(today, offset)
    const dateStr = formatDate(d)
    const dateIso = resolveTaipeiDateKey(d)
    const isPast = dateIso < todayIso

    try {
      const origin = resolveInternalApiOrigin(req)
      const mopsParams = new URLSearchParams({ date: dateStr })
      if (stockCodes.length > 0) mopsParams.set('codes', stockCodes.join(','))
      const mopsUrl = `${origin}/api/mops-announcements?${mopsParams.toString()}`
      const mopsRes = await (req?.internalFetch ?? fetch)(mopsUrl, {
        signal: AbortSignal.timeout(3000),
        headers: buildInternalAuthHeaders(),
      })
      if (!mopsRes.ok) {
        maintenance?.noteMops({ failed: true })
        onDayOutcome?.({ date: dateIso, status: 'failed' })
        return []
      }

      const mopsData = await mopsRes.json()
      maintenance?.noteMops({
        failed: mopsData?.fallbackReason === 'mops-failed',
        finmindMaintenance: mopsData?.finmindMaintenance || null,
      })
      onDayOutcome?.({
        date: dateIso,
        status: mopsData?.fallbackReason === 'mops-failed' ? 'failed' : 'ok',
      })
      const announcements = mopsData.announcements || []
      const relevant = announcements.filter(
        (a) => a.type === 'conference' && (stockCodes.length === 0 || stockCodes.includes(a.code))
      )

      return relevant.map((ann) => ({
        id: `mops-conf-${ann.code}-${dateStr}`,
        date: dateIso,
        eventDate: dateIso,
        type: 'conference',
        eventType: 'earnings',
        source: 'mops',
        title: `${resolveCompanyLabel(ann.code, ann.name)} 法說會`,
        detail: ann.title,
        stocks: [ann.code],
        status: isPast ? 'completed' : 'pending',
        pred: isPast ? null : 'neutral',
        predReason: isPast ? '法說會已舉行' : '法說會結果待觀察',
        catalystType: 'conference',
        impact: 'high',
        link: String(ann.link || '').trim() || MOPS_CONFERENCE_PAGE_URL,
      }))
    } catch {
      maintenance?.noteMops({ failed: true })
      onDayOutcome?.({ date: dateIso, status: 'failed' })
      return []
    }
  })

  const settled = await Promise.allSettled(tasks)
  return settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
}

function formatDate(d) {
  return (resolveTaipeiDateKey(d) || '').replace(/-/g, '')
}

// ── FinMind 個股新聞事件 ──
export async function fetchFinMindNewsEvents(today, rangeDays, stockCodes, req) {
  if (stockCodes.length === 0) return []
  const events = []

  try {
    for (const code of stockCodes) {
      const origin = resolveInternalApiOrigin(req)
      const newsUrl = `${origin}/api/finmind?dataset=news&code=${code}&start_date=${formatDateForFinMind(
        shiftDate(today, -90)
      )}`

      const newsRes = await fetch(newsUrl, {
        signal: AbortSignal.timeout(5000),
        headers: buildInternalAuthHeaders(),
      })
      if (!newsRes.ok) continue

      const newsData = await newsRes.json()
      const news = newsData.data || []
      events.push(...deriveEventsFromNewsRows(news, code, { today, rangeDays }))
    }
  } catch (err) {
    console.warn('FinMind news fetch error:', err.message)
  }

  return dedupeCalendarEvents(events)
}

function sourcePriority(source) {
  return SOURCE_MERGE_PRIORITY[String(source || '').toLowerCase()] || 0
}

function hasCompanyNameInTitle(title) {
  return /[\u4e00-\u9fffA-Za-z]+\s*\(\d{4,6}[A-Z]?L?\)/.test(String(title || ''))
}

function mergeDuplicateEvents(existing, incoming) {
  const existingEstimated = isEstimatedCalendarEvent(existing)
  const incomingEstimated = isEstimatedCalendarEvent(incoming)
  let primary
  let secondary
  if (existingEstimated !== incomingEstimated) {
    // Official dated record always supersedes an estimated fallback record.
    primary = incomingEstimated ? existing : incoming
    secondary = primary === incoming ? existing : incoming
  } else {
    const existingRank = sourcePriority(existing?.source)
    const incomingRank = sourcePriority(incoming?.source)
    primary = incomingRank > existingRank ? incoming : existing
    secondary = primary === incoming ? existing : incoming
  }

  const title = hasCompanyNameInTitle(primary?.title)
    ? primary.title
    : hasCompanyNameInTitle(secondary?.title)
      ? secondary.title
      : primary?.title || secondary?.title || ''

  return {
    ...secondary,
    ...primary,
    title,
    detail: primary?.detail || secondary?.detail || '',
    link: primary?.link || secondary?.link || '',
    time: primary?.time || secondary?.time || '',
    canonicalSource: primary?.canonicalSource || secondary?.canonicalSource || null,
    cashDividend: primary?.cashDividend ?? secondary?.cashDividend ?? null,
    stockDividend: primary?.stockDividend ?? secondary?.stockDividend ?? null,
    dividendYear: primary?.dividendYear ?? secondary?.dividendYear ?? null,
    announcementDate: primary?.announcementDate ?? secondary?.announcementDate ?? null,
    reasonForCapitalReduction:
      primary?.reasonForCapitalReduction ?? secondary?.reasonForCapitalReduction ?? null,
    postReductionReferencePrice:
      primary?.postReductionReferencePrice ?? secondary?.postReductionReferencePrice ?? null,
    souvenir: primary?.souvenir || secondary?.souvenir || '',
  }
}

export function dedupeCalendarEvents(events) {
  const indexByKey = new Map()
  const rows = []

  for (const event of Array.isArray(events) ? events : []) {
    if (!event) continue
    const key = buildCanonicalEventSemanticKey(event)
    if (!key) continue
    const existingIndex = indexByKey.get(key)
    if (existingIndex == null) {
      indexByKey.set(key, rows.length)
      rows.push(event)
      continue
    }
    rows[existingIndex] = mergeDuplicateEvents(rows[existingIndex], event)
  }

  return rows
}

function mapGeminiType(geminiType) {
  if (geminiType.includes('法說') || geminiType.includes('財報') || geminiType.includes('營收')) {
    return 'earnings'
  }
  if (geminiType.includes('股東')) return 'shareholding-meeting'
  if (geminiType.includes('除權') || geminiType.includes('除息')) return 'ex-dividend'
  if (/(併購|收購|合併|轉型|換將|重大投資|政策|法規|補助)/u.test(geminiType)) {
    return 'strategic'
  }
  return 'other'
}

export function mapGeminiFactsToEvents(facts = [], today, rangeDays, stockCodes = []) {
  const startDate = resolveTaipeiDateKey(today)
  const endDate = addDateOnlyDays(startDate, rangeDays)

  const events = []
  for (const fact of Array.isArray(facts) ? facts : []) {
    if (!fact?.date || !fact?.eventType || fact?.confidence !== 'confirmed') continue
    if (stockCodes.length > 0 && !stockCodes.includes(fact.code)) continue

    if (!isDateInRange(fact.date, startDate, endDate)) continue

    const type = mapGeminiType(String(fact.eventType))
    events.push({
      id: `gemini-${fact.code}-${fact.date}-${type}`,
      date: fact.date,
      type,
      eventType: type,
      source: 'gemini-research',
      title: `${fact.name}(${fact.code}) ${fact.eventType}`,
      detail: fact.source || 'Gemini 事件蒐集',
      stocks: fact.code ? [fact.code] : [],
      status: 'pending',
      pred: 'neutral',
      predReason: '已確認事件，待觀察實際影響',
      catalystType:
        type === 'earnings'
          ? 'earnings'
          : type === 'shareholding-meeting' || type === 'ex-dividend'
            ? 'corporate'
            : type === 'strategic'
              ? 'corporate'
              : 'other',
      impact:
        type === 'earnings' || type === 'shareholding-meeting' || type === 'strategic'
          ? 'high'
          : 'medium',
      citation: fact.source || '',
      link: fact.source || '',
    })
  }

  return events
}

export async function loadGeminiCalendarEvents() {
  // Static docs/gemini-research/ snapshots (frozen 2026-04-10) were retired in W2-4.
  return []
}

export default withApiAuth(handler)
