import { buildInternalAuthHeaders, withApiAuth } from './_lib/auth-middleware.js'
import { resolveInternalApiOrigin } from './_lib/signed-url.js'
import { getCachedResponse, setCachedResponse } from './_lib/cache.js'
import { queryFinMindDataset } from './_lib/finmind-governor.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from './_lib/finmind-maintenance.js'
import { buildFixedCalendarEvents } from '../src/lib/calendarFixedEvents.js'
import { inferEventType } from '../src/lib/eventTypeMeta.js'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import { formatTaipeiDate, normalizeTradingDayKey } from '../src/lib/datetime.js'
import {
  classifyNewsSource,
  readNewsSourceQualityMode,
  shouldEnforceNewsSourceQuality,
} from '../src/lib/newsSourceQuality.js'
// Vercel Serverless Function — 自動事件行事曆 API
// 整合多種來源產生投資事件：
// 1. MOPS 重大訊息（法說會、股利、重訊）
// 2. 月營收公布日（每月 1-10 號）
// 3. TWSE 除權息日程
// 4. 固定行事曆（FOMC、央行、財報季）

const FIXED_EVENT_LOOKAHEAD_DAYS = 45
const GEMINI_EVENT_LOOKAHEAD_DAYS = 60
const ANNOUNCEMENT_LOOKBACK_DAYS = 7
const FSC_PRESS_RSS_URL = 'https://www.fsc.gov.tw/RSS/Messages?language=chinese&serno=201202290009'
const CBC_PRESS_LIST_URL = 'https://www.cbc.gov.tw/tw/lp-302-1.html'
const CBC_BOARD_SCHEDULE_URL = 'https://www.cbc.gov.tw/tw/cp-357-189514-82841-1.html'
const TWSE_EX_RIGHTS_URL = 'https://www.twse.com.tw/exchangeReport/TWT48U?response=json'
const MOF_TRADE_NEWS_URL = 'https://www.mof.gov.tw/singlehtml/121?cntId=1201'
const DGBAS_RELEASE_CALENDAR_URL = 'https://www.stat.gov.tw/News_NoticeCalendar.aspx?n=3717'
const DGBAS_CPI_REFERENCE_URL = 'https://ws.dgbas.gov.tw/win/dgbas03/bs7/sdds/english/cpi.htm'
const TWSE_EX_RIGHTS_PAGE_URL = 'https://www.twse.com.tw/zh/page/trading/exchange/TWT48U.html'
const DGBAS_GDP_NEWS_URL = 'https://www.stat.gov.tw/News.aspx?n=3703&sms=10980'
const DETAIL_CACHE_TTL_SECONDS = 300
const DETAIL_CONCURRENCY_LIMIT = 2
const MARKET_CONTEXT_SOURCES = new Set([
  'dgbas-calendar',
  'cbc-calendar',
  'cbc-news',
  'fsc-rss',
  'mof-calendar',
])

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

  const timeMatch = raw.match(/(\d{1,2})[:時](\d{2})/)
  const time = timeMatch
    ? `${String(Number(timeMatch[1])).padStart(2, '0')}:${String(Number(timeMatch[2])).padStart(2, '0')}`
    : ''

  return {
    date,
    time,
  }
}

function readNumericDateToken(value) {
  const match = String(value || '').match(/(\d{1,2})/)
  return match ? Number(match[1]) : null
}

function isBusinessDay(date) {
  const day = date.getDay()
  return day !== 0 && day !== 6
}

function nthBusinessDayAfterMonthEnd(year, month, nth = 5) {
  let cursor = new Date(year, month, 1)
  let businessCount = 0

  while (businessCount < nth) {
    if (isBusinessDay(cursor)) businessCount += 1
    if (businessCount === nth) {
      return formatIsoDate(cursor.getFullYear(), cursor.getMonth() + 1, cursor.getDate())
    }
    cursor.setDate(cursor.getDate() + 1)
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
    link,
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

function coerceMonthDayToIso(month, day, baseDate = new Date()) {
  const baseKey = resolveTaipeiDateKey(baseDate)
  if (!baseKey) return null
  const currentYear = Number(baseKey.slice(0, 4))
  let candidate = formatIsoDate(currentYear, month, day)
  if (candidate < addDateOnlyDays(baseKey, -30)) {
    candidate = formatIsoDate(currentYear + 1, month, day)
  }
  return candidate
}

function extractIsoDateFromText(text = '', baseDate = new Date()) {
  const raw = normalizeText(text)
  if (!raw) return null

  const isoMatch = raw.match(/(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})/)
  if (isoMatch) {
    return formatIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
  }

  const rocMatch = raw.match(/(\d{2,3})年\s*(\d{1,2})月\s*(\d{1,2})日/)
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

  const monthDayMatch = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (monthDayMatch) {
    return coerceMonthDayToIso(Number(monthDayMatch[1]), Number(monthDayMatch[2]), baseDate)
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
      pubDate: parseRocDateString(pubDate) || pubDate,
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

function parseCbcBoardScheduleDates(html = '') {
  return [...html.matchAll(/(\d{2,3})年(\d{1,2})月(\d{1,2})日/g)].map((match) =>
    formatIsoDate(Number(match[1]) + 1911, Number(match[2]), Number(match[3]))
  )
}

function buildStatCalendarDate(year, monthIndex, item = {}) {
  const day = readNumericDateToken(item?.date)
  if (!day) return null
  return formatIsoDate(year, monthIndex + 1, day)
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

export function buildDgbasMacroCalendarEvents(
  html = '',
  { today = new Date(), rangeDays = 30 } = {}
) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endDate = addDateOnlyDays(todayKey, rangeDays)
  const year = Number(todayKey?.slice(0, 4))
  if (!todayKey || !endDate || !Number.isFinite(year)) return events

  const gdpAdvanceTimedatas = extractStatCalendarTimedatas(html, '國民所得概估統計')
  for (let monthIndex = 0; monthIndex < gdpAdvanceTimedatas.length; monthIndex += 1) {
    for (const item of gdpAdvanceTimedatas[monthIndex] || []) {
      const date = buildStatCalendarDate(year, monthIndex, item)
      if (!isIsoDateInWindow(date, today, endDate)) continue
      const quarter = normalizeText(item.notice || '').replace(/[()]/g, '')
      const time = normalizeText(item.time || '')
      events.push(
        createCalendarEvent({
          id: `dgbas-gdp-advance-${date}`,
          date,
          time,
          type: 'macro',
          source: 'dgbas-calendar',
          title: `${quarter || 'GDP'} 概估`,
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

  const gdpTimedatas = extractStatCalendarTimedatas(
    html,
    '國內生產毛額、國民所得、經濟成長率及平減指數'
  )
  const forecastTimedatas = extractStatCalendarTimedatas(html, '經濟預測')
  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    const gdpEntry = (gdpTimedatas[monthIndex] || [])[0] || null
    const forecastEntry = (forecastTimedatas[monthIndex] || [])[0] || null
    const referenceEntry = gdpEntry || forecastEntry
    if (!referenceEntry) continue
    const date = buildStatCalendarDate(year, monthIndex, referenceEntry)
    if (!isIsoDateInWindow(date, today, endDate)) continue
    const time = normalizeText(referenceEntry.time || gdpEntry?.time || forecastEntry?.time || '')
    const notice = normalizeText(gdpEntry?.notice || forecastEntry?.notice || '').replace(
      /[()]/g,
      ''
    )
    events.push(
      createCalendarEvent({
        id: `dgbas-gdp-final-${date}`,
        date,
        time,
        type: 'macro',
        source: 'dgbas-calendar',
        title: `${notice || 'GDP'} 更新`,
        detail: '這天會把 GDP、國民所得與年度展望一起攤開來看，市場會順手重估出口鏈與內需節奏。',
        predReason: '官方 GDP / 經濟預測更新時點',
        catalystType: 'macro',
        impact: 'high',
        link: DGBAS_RELEASE_CALENDAR_URL,
        marketSegment: 'macro',
      })
    )
  }

  const [, todayMonth] = todayKey.split('-').map(Number)
  for (let offset = 0; offset < 2; offset += 1) {
    const referenceMonth = new Date(Date.UTC(year, todayMonth - 1 + offset + 1, 1))
    const releaseDate = nthBusinessDayAfterMonthEnd(
      referenceMonth.getUTCFullYear(),
      referenceMonth.getUTCMonth() + 1,
      5
    )
    if (!isIsoDateInWindow(releaseDate, today, endDate)) continue
    const statsMonth = new Date(referenceMonth)
    statsMonth.setUTCMonth(statsMonth.getUTCMonth() - 1)
    const label = `${statsMonth.getUTCFullYear()}/${String(statsMonth.getUTCMonth() + 1).padStart(
      2,
      '0'
    )}`
    events.push(
      createCalendarEvent({
        id: `dgbas-cpi-${releaseDate}`,
        date: releaseDate,
        time: '16:00',
        type: 'macro',
        source: 'dgbas-calendar',
        title: `${label} CPI / PPI 公布`,
        detail:
          '主計總處通常在下午 4 點更新物價數字，利率敏感、內需與零售股常會先看這組資料怎麼落地。',
        predReason: '官方物價統計固定發布節奏',
        catalystType: 'macro',
        impact: 'high',
        link: DGBAS_CPI_REFERENCE_URL,
        marketSegment: 'macro',
      })
    )
  }

  return events.filter(Boolean)
}

export function buildTwseExRightsEventsFromResponse(
  payload = {},
  { today = new Date(), rangeDays = 30 } = {}
) {
  const endDate = shiftDate(today, rangeDays)
  const rows = Array.isArray(payload?.data) ? payload.data : []

  return rows
    .map((row) => {
      const date = parseRocDateString(row?.[0])
      if (!isIsoDateInWindow(date, today, endDate)) return null
      const code = normalizeText(row?.[1])
      const name = normalizeText(row?.[2])
      const dividendType = normalizeText(row?.[3]) || '除權息'
      const cashDividendRaw = normalizeText(row?.[7])
      // ROOT (unannounced ≠ zero): an absent/blank cash-dividend column means TWSE has not
      // announced one. `Number('')` is 0 and `Number.isFinite(0)` is true, so the blank case took
      // the announced branch and printed 現金股利 0.00 元 — a figure TWSE never published — while
      // the `現金股利待公告` fallback beside it stayed unreachable for exactly that case. Decide on
      // the RAW string first; only a non-empty raw value may be read as a number.
      const cashDividend = cashDividendRaw === '' ? null : Number(cashDividendRaw)
      const cashDividendLabel =
        cashDividend != null && Number.isFinite(cashDividend)
          ? `現金股利 ${cashDividend.toFixed(2)} 元`
          : cashDividendRaw || '現金股利待公告'

      return {
        event: createCalendarEvent({
          id: `twse-ex-rights-${code}-${date}`,
          date,
          type: 'dividend',
          source: 'twse-ex-rights',
          title: `${name}(${code}) ${dividendType}`,
          detail: `${cashDividendLabel}，除權息日靠近時，殖利率與填息題材通常會重新被拿出來看。`,
          predReason: 'TWSE 除權息預告表',
          catalystType: 'dividend',
          impact: 'medium',
          link: TWSE_EX_RIGHTS_PAGE_URL,
          marketSegment: 'calendar',
          stocks: code ? [code] : [],
        }),
        sortCashDividend: Number.isFinite(cashDividend) ? cashDividend : -1,
      }
    })
    .filter(Boolean)
    .sort((left, right) => {
      const dateDiff = String(left.event?.date || '').localeCompare(String(right.event?.date || ''))
      if (dateDiff !== 0) return dateDiff
      return right.sortCashDividend - left.sortCashDividend
    })
    .slice(0, 8)
    .map((item) => item.event)
}

export function buildFinMindDividendEventsFromRows(
  rows = [],
  { today = new Date(), rangeDays = 30 } = {}
) {
  const endDate = shiftDate(today, rangeDays)

  return (Array.isArray(rows) ? rows : [])
    .flatMap((row) => {
      const code = normalizeText(row?.stock_id)
      const name = normalizeText(row?.stock_name) || normalizeText(row?.stock_name_tw) || code
      const year = normalizeText(row?.year)
      const cashDividend = toNullableNumber(row?.CashEarningsDistribution)
      const stockDividend = toNullableNumber(row?.StockEarningsDistribution)
      const announcementDate = String(row?.AnnouncementDate || row?.date || '').trim() || null

      const entries = [
        {
          eventSubType: 'ex-dividend',
          date: String(row?.CashExDividendTradingDate || '').trim(),
          titleSuffix: '除息',
        },
        {
          eventSubType: 'ex-rights',
          date: String(row?.StockExDividendTradingDate || '').trim(),
          titleSuffix: '除權',
        },
      ]

      return entries
        .map((entry) => {
          if (!isIsoDateInWindow(entry.date, today, endDate)) return null
          const detailParts = []
          if (Number.isFinite(cashDividend) && cashDividend > 0) {
            detailParts.push(`預計配息 ${cashDividend.toFixed(1)} 元 / 股`)
          }
          if (Number.isFinite(stockDividend) && stockDividend > 0) {
            detailParts.push(`預計配股 ${stockDividend.toFixed(2)} 股 / 股`)
          }

          return createCalendarEvent({
            id: `finmind-dividend-${code}-${entry.eventSubType}-${entry.date}`,
            date: entry.date,
            type: 'dividend',
            eventType: 'ex-dividend',
            eventSubType: entry.eventSubType,
            source: 'finmind-dividend',
            canonicalSource: 'TaiwanStockDividend',
            title: `${name}(${code}) ${entry.titleSuffix}`,
            detail:
              detailParts.join(' · ') ||
              '除權息日期以 FinMind canonical source 為準，持股價格會在當日做參考調整。',
            predReason: 'FinMind TaiwanStockDividend',
            catalystType: 'corporate',
            impact: entry.eventSubType === 'ex-dividend' ? 'medium' : 'high',
            marketSegment: 'calendar',
            stocks: code ? [code] : [],
            cashDividend: Number.isFinite(cashDividend) ? cashDividend : null,
            stockDividend: Number.isFinite(stockDividend) ? stockDividend : null,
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

      const code = normalizeText(row?.stock_id)
      const reason = normalizeText(row?.ReasonforCapitalReduction) || 'Capital reduction'
      const postReductionReferencePrice = toNullableNumber(row?.PostReductionReferencePrice)

      return createCalendarEvent({
        id: `finmind-capital-reduction-${code}-${date}`,
        date,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'capital-reduction',
        source: 'finmind-capital-reduction',
        canonicalSource: 'TaiwanStockCapitalReductionReferencePrice',
        title: `${code} 減資恢復買賣`,
        detail: `減資原因 ${reason}${Number.isFinite(postReductionReferencePrice) ? ` · 參考價 ${postReductionReferencePrice.toFixed(2)}` : ''}`,
        predReason: 'FinMind TaiwanStockCapitalReductionReferencePrice',
        catalystType: 'corporate',
        impact: 'high',
        marketSegment: 'calendar',
        stocks: code ? [code] : [],
        reasonForCapitalReduction: reason,
        postReductionReferencePrice: Number.isFinite(postReductionReferencePrice)
          ? postReductionReferencePrice
          : null,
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

async function fetchFscAnnouncementEvents(today, _rangeDays, { signal = null } = {}) {
  try {
    const xml = await fetchText(FSC_PRESS_RSS_URL, 3500, signal)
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
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('FSC announcements fetch error:', error.message)
    return []
  }
}

async function fetchCbcAnnouncementEvents(today, _rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(CBC_PRESS_LIST_URL, 3500, signal)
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
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC announcements fetch error:', error.message)
    return []
  }
}

async function fetchCbcBoardMeetingEvents(today, rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(CBC_BOARD_SCHEDULE_URL, 3500, signal)
    const endDate = shiftDate(today, rangeDays)
    return parseCbcBoardScheduleDates(html)
      .filter((date) => isIsoDateInWindow(date, today, endDate))
      .map((date) =>
        createCalendarEvent({
          id: `cbc-board-${date}`,
          date,
          time: '16:00',
          type: 'macro',
          source: 'cbc-calendar',
          title: '台灣央行理監事會議',
          detail: '利率與選擇性信用管制通常都在這天定調，金融、營建與高股息族群容易先被點名。',
          predReason: '央行公告之年度理監事會議日期',
          catalystType: 'macro',
          impact: 'high',
          link: CBC_BOARD_SCHEDULE_URL,
          marketSegment: 'central-bank',
        })
      )
      .filter(Boolean)
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC board schedule fetch error:', error.message)
    return []
  }
}

async function fetchCbcFxCalendarEvents(today, rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(CBC_PRESS_LIST_URL, 3500, signal)
    const latestReserve = parseCbcPressList(html).find((item) => /外匯存底/.test(item.title))
    if (!latestReserve?.link) return []

    const detailHtml = await fetchText(latestReserve.link, 3500, signal)
    const nextReleaseMatch = detailHtml.match(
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
        source: 'cbc-calendar',
        title: '央行外匯存底公布',
        detail: '外匯存底固定在下午更新，台幣、壽險與金控題材通常會順手被拿來比對。',
        predReason: '央行外匯存底新聞稿註記之下次發布時間',
        catalystType: 'macro',
        impact: 'medium',
        link: latestReserve.link,
        marketSegment: 'central-bank',
      }),
    ].filter(Boolean)
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('CBC FX calendar fetch error:', error.message)
    return []
  }
}

async function fetchTwseExRightsEvents(today, rangeDays) {
  try {
    const response = await fetch(TWSE_EX_RIGHTS_URL, {
      signal: AbortSignal.timeout(3500),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'portfolio-dashboard/1.0',
      },
    })
    if (!response.ok) return []
    const payload = await response.json()
    return buildTwseExRightsEventsFromResponse(payload, { today, rangeDays })
  } catch (error) {
    console.warn('TWSE ex-rights fetch error:', error.message)
    return []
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
  if (stockCodes.length === 0) return []

  const todayKey = resolveTaipeiDateKey(today)
  if (!todayKey) return []
  const startDate = `${Number(todayKey.slice(0, 4)) - 1}-01-01`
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
      if (maintenance?.note(error)) return []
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
      if (maintenance?.note(error)) return []
      console.warn('[event-calendar] FinMind capital reduction failed:', code, error?.message)
      return []
    }
  })

  const settled = await Promise.allSettled([...dividendTasks, ...capitalReductionTasks])
  const abortResult = settled.find(
    (result) => result.status === 'rejected' && isAbortError(result.reason)
  )
  if (abortResult) throw abortResult.reason
  return settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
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
}) {
  const normalizedDate = eventDate || date
  const eventTitle = String(title || '').trim()
  if (!normalizedDate || !eventTitle) return null

  return createCalendarEvent({
    id: `${source}-${code}-${eventType}-${normalizedDate}-${eventTitle.slice(0, 24)}`,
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
  })
}

function deriveEventsFromNewsRows(
  rows = [],
  code = '',
  { today = new Date(), rangeDays = 30, qualityMode = readNewsSourceQualityMode(process.env) } = {}
) {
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
    const title = normalizeText(row?.title)
    const description = normalizeText(row?.description)
    const combinedText = `${title} ${description}`.trim()
    if (!combinedText) continue

    const newsDate = String(row?.date || '')
      .trim()
      .slice(0, 10)
    const extractedEventDate = extractIsoDateFromText(combinedText, today)
    const souvenir = extractSouvenirText(combinedText)
    const hasShareholderKeyword = /股東(?:常)?會|股東臨時會/u.test(combinedText)
    const hasInformationalKeyword = /紀念品|股東贈品|股東禮/u.test(combinedText)
    const hasStrategicKeyword = strategicPattern.test(combinedText)

    if (hasShareholderKeyword) {
      const eventDate = extractedEventDate || newsDate
      if (isIsoDateInWindow(eventDate, today, endDate)) {
        events.push(
          buildDerivedFinMindEvent({
            code,
            date: newsDate,
            eventDate,
            title: `${code} ${title}`.trim(),
            detail: description || title,
            link: String(row?.link || '').trim(),
            source: 'finmind-news',
            eventType: 'shareholding-meeting',
            catalystType: 'corporate',
            impact: souvenir ? 'medium' : 'high',
            souvenir,
          })
        )
      } else if (
        hasInformationalKeyword &&
        newsDate &&
        isIsoDateInWindow(newsDate, startDate, endDate)
      ) {
        events.push(
          buildDerivedFinMindEvent({
            code,
            date: newsDate,
            title: `${code} ${title}`.trim(),
            detail: description || title,
            link: String(row?.link || '').trim(),
            source: 'finmind-news',
            eventType: 'informational',
            catalystType: 'corporate',
            impact: 'low',
            souvenir,
          })
        )
      }
      continue
    }

    if (hasInformationalKeyword) {
      if (!newsDate || !isIsoDateInWindow(newsDate, startDate, endDate)) continue
      events.push(
        buildDerivedFinMindEvent({
          code,
          date: newsDate,
          title: `${code} ${title}`.trim(),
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
        title: `${code} ${title}`.trim(),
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
  { today = new Date(), rangeDays = 30, signal = null, maintenance = null } = {}
) {
  if (stockCodes.length === 0) return []

  const startDate = formatDateForFinMind(shiftDate(today, 90 * -1))
  const tasks = stockCodes.map(async (code) => {
    try {
      throwIfDetailAborted(signal)
      const rows = await queryFinMindDataset('news', {
        code,
        startDate,
        timeoutMs: 3000,
        signal,
      })
      throwIfDetailAborted(signal)
      return deriveEventsFromNewsRows(rows, code, { today, rangeDays })
    } catch (error) {
      if (isAbortError(error)) throw error
      if (maintenance?.note(error)) return []
      console.warn('[event-calendar] FinMind news derived events failed:', code, error?.message)
      return []
    }
  })

  const settled = await Promise.allSettled(tasks)
  const abortResult = settled.find(
    (result) => result.status === 'rejected' && isAbortError(result.reason)
  )
  if (abortResult) throw abortResult.reason
  return settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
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
      const response = await fetch(`${origin}/api/mops-announcements?${params.toString()}`, {
        signal: mergeAbortSignals(signal, 3000),
        headers: buildInternalAuthHeaders(),
      })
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

        if (announcement?.type === 'shareholder') {
          const eventDate = extractIsoDateFromText(title, today) || dateKey
          if (!isIsoDateInWindow(eventDate, today, shiftDate(today, rangeDays))) continue
          dayEvents.push(
            buildDerivedFinMindEvent({
              code,
              date: dateKey,
              eventDate,
              title: `${announcement?.name || code}(${code}) 股東會`,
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
              title: `${announcement?.name || code}(${code}) ${title}`,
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
              title: `${announcement?.name || code}(${code}) ${title}`,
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

async function fetchMofTradeReleaseEvents(today, rangeDays, { signal = null } = {}) {
  try {
    const html = await fetchText(MOF_TRADE_NEWS_URL, 3500, signal)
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
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('MOF trade release fetch error:', error.message)
    return []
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
  const fixedLookaheadDays = Math.max(rangeDays, FIXED_EVENT_LOOKAHEAD_DAYS)
  const geminiLookaheadDays = Math.max(rangeDays, GEMINI_EVENT_LOOKAHEAD_DAYS)
  const events = []
  const maintenance = createFinMindMaintenanceTracker()

  throwIfDetailAborted(signal)
  events.push(...generateRevenueAnnouncementEvents(today, rangeDays, stockCodes))
  events.push(...generateFixedCalendarEvents(today, fixedLookaheadDays))
  events.push(...generateDividendSeasonEvents(today, fixedLookaheadDays, stockCodes))

  const settled = await Promise.allSettled([
    fetchText(DGBAS_RELEASE_CALENDAR_URL, 3500, signal).then((html) =>
      buildDgbasMacroCalendarEvents(html, { today, rangeDays: fixedLookaheadDays })
    ),
    fetchCbcBoardMeetingEvents(today, fixedLookaheadDays, { signal }),
    fetchCbcFxCalendarEvents(today, fixedLookaheadDays, { signal }),
    fetchCbcAnnouncementEvents(today, fixedLookaheadDays, { signal }),
    fetchFscAnnouncementEvents(today, fixedLookaheadDays, { signal }),
    fetchFinMindDividendEvents(today, fixedLookaheadDays, stockCodes, { signal, maintenance }),
    fetchMofTradeReleaseEvents(today, fixedLookaheadDays, { signal }),
    fetchFinMindDerivedEvents(stockCodes, { today, rangeDays, signal, maintenance }),
    fetchMopsDerivedEvents(today, rangeDays, stockCodes, req, { signal, maintenance }),
  ])
  throwOnSettledAbort(settled)
  throwIfDetailAborted(signal)

  const [
    dgbasMacroEvents,
    cbcBoardEvents,
    cbcFxEvents,
    cbcAnnouncementEvents,
    fscAnnouncementEvents,
    finmindDividendEvents,
    mofTradeReleaseEvents,
    finmindDerivedEvents,
    mopsDerivedEvents,
  ] = settled.map(getSettledEvents)

  events.push(
    ...dgbasMacroEvents,
    ...cbcBoardEvents,
    ...cbcFxEvents,
    ...cbcAnnouncementEvents,
    ...fscAnnouncementEvents,
    ...finmindDividendEvents,
    ...mofTradeReleaseEvents,
    ...finmindDerivedEvents,
    ...mopsDerivedEvents
  )

  let geminiEvents = []
  try {
    throwIfDetailAborted(signal)
    geminiEvents = await loadGeminiCalendarEvents(today, geminiLookaheadDays, stockCodes)
    throwIfDetailAborted(signal)
    events.push(...geminiEvents)
  } catch (error) {
    if (isAbortError(error)) throw error
    console.warn('Gemini 事件載入失敗（不影響其他事件）:', error.message)
  }

  const dedupedEvents = addGeneratedMetadata(events, generatedAt)
  const finmindNewsEventCount = finmindDerivedEvents.length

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
    ...maintenance.payload(),
    sources: [
      'revenue-calendar',
      'fixed-calendar',
      dgbasMacroEvents.length > 0 ? 'dgbas-calendar' : null,
      cbcBoardEvents.length > 0 || cbcFxEvents.length > 0 ? 'cbc-calendar' : null,
      cbcAnnouncementEvents.length > 0 ? 'cbc-news' : null,
      fscAnnouncementEvents.length > 0 ? 'fsc-rss' : null,
      finmindDividendEvents.length > 0 ? 'finmind-dividend' : null,
      mofTradeReleaseEvents.length > 0 ? 'mof-calendar' : null,
      'dividend-season',
      finmindDerivedEvents.length > 0 ? 'finmind-news' : null,
      mopsDerivedEvents.length > 0 ? 'mops' : null,
      geminiEvents.length > 0 ? 'gemini-research' : null,
    ].filter(Boolean),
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

async function handler(req, res) {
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
  const geminiLookaheadDays = Math.max(rangeDays, GEMINI_EVENT_LOOKAHEAD_DAYS)

  try {
    const today = new Date()
    const events = []
    const generatedAt = new Date().toISOString()

    // ── 1. 月營收公布日（每月 1-10 號，所有上市櫃公司） ──
    const revenueEvents = generateRevenueAnnouncementEvents(today, rangeDays, stockCodes)
    events.push(...revenueEvents)

    // ── 2. 固定行事曆事件（FOMC、財報季） ──
    const fixedEvents = generateFixedCalendarEvents(today, fixedLookaheadDays)
    events.push(...fixedEvents)

    // ── 3. 官方總經 / 央行 / 監理 calendar 與公告 ──
    const emptySettled = { status: 'fulfilled', value: [] }
    let dgbasMacroEvents = emptySettled
    let cbcBoardEvents = emptySettled
    let cbcFxEvents = emptySettled
    let cbcAnnouncementEvents = emptySettled
    let fscAnnouncementEvents = emptySettled
    let finmindDividendEvents = emptySettled
    let mofTradeReleaseEvents = emptySettled
    let mopsDerivedEvents = emptySettled
    let finmindDerivedEvents = emptySettled
    const maintenance = createFinMindMaintenanceTracker()

    if (fastMode) {
      ;[finmindDerivedEvents] = await Promise.allSettled([
        fetchFinMindDerivedEvents(stockCodes, { today, rangeDays, maintenance }),
      ])
    } else {
      ;[
        dgbasMacroEvents,
        cbcBoardEvents,
        cbcFxEvents,
        cbcAnnouncementEvents,
        fscAnnouncementEvents,
        finmindDividendEvents,
        mofTradeReleaseEvents,
        finmindDerivedEvents,
        mopsDerivedEvents,
      ] = await Promise.allSettled([
        fetchText(DGBAS_RELEASE_CALENDAR_URL, 3500).then((html) =>
          buildDgbasMacroCalendarEvents(html, { today, rangeDays: fixedLookaheadDays })
        ),
        fetchCbcBoardMeetingEvents(today, fixedLookaheadDays),
        fetchCbcFxCalendarEvents(today, fixedLookaheadDays),
        fetchCbcAnnouncementEvents(today, fixedLookaheadDays),
        fetchFscAnnouncementEvents(today, fixedLookaheadDays),
        fetchFinMindDividendEvents(today, fixedLookaheadDays, stockCodes, { maintenance }),
        fetchMofTradeReleaseEvents(today, fixedLookaheadDays),
        fetchFinMindDerivedEvents(stockCodes, { today, rangeDays, maintenance }),
        fetchMopsDerivedEvents(today, rangeDays, stockCodes, req, { maintenance }),
      ])
    }

    for (const result of [
      dgbasMacroEvents,
      cbcBoardEvents,
      cbcFxEvents,
      cbcAnnouncementEvents,
      fscAnnouncementEvents,
      finmindDividendEvents,
      mofTradeReleaseEvents,
      finmindDerivedEvents,
      mopsDerivedEvents,
    ]) {
      if (result.status === 'fulfilled') {
        events.push(...(result.value || []))
      }
    }

    // ── 4. 除權息旺季提醒（TWSE 預告失敗時至少保留季節提醒） ──
    const dividendEvents = generateDividendSeasonEvents(today, fixedLookaheadDays, stockCodes)
    events.push(...dividendEvents)

    // ── 5. MOPS 事件衍生 / FinMind news-derived events ──

    // ── 6. Gemini 蒐集的已確認事件（即時 API fallback） ──
    let geminiEvents = []
    try {
      geminiEvents = await loadGeminiCalendarEvents(today, geminiLookaheadDays, stockCodes)
    } catch (geminiError) {
      console.warn('Gemini 事件載入失敗（不影響其他事件）:', geminiError.message)
    }
    events.push(...geminiEvents)

    // 去重後按日期排序
    const dedupedEvents = dedupeCalendarEvents(events).map((event) => ({
      ...event,
      eventDate: event?.eventDate || event?.date || null,
      sourceUpdatedAt: String(event?.sourceUpdatedAt || generatedAt).trim() || generatedAt,
    }))
    dedupedEvents.sort((a, b) => a.date.localeCompare(b.date))

    return res.status(200).json({
      success: true,
      events: dedupedEvents,
      mode: fastMode ? 'fast' : 'full',
      sources: [
        'revenue-calendar',
        'fixed-calendar',
        dgbasMacroEvents.status === 'fulfilled' && dgbasMacroEvents.value?.length > 0
          ? 'dgbas-calendar'
          : null,
        cbcBoardEvents.status === 'fulfilled' && cbcBoardEvents.value?.length > 0
          ? 'cbc-calendar'
          : null,
        cbcAnnouncementEvents.status === 'fulfilled' && cbcAnnouncementEvents.value?.length > 0
          ? 'cbc-news'
          : null,
        fscAnnouncementEvents.status === 'fulfilled' && fscAnnouncementEvents.value?.length > 0
          ? 'fsc-rss'
          : null,
        finmindDividendEvents.status === 'fulfilled' && finmindDividendEvents.value?.length > 0
          ? 'finmind-dividend'
          : null,
        mofTradeReleaseEvents.status === 'fulfilled' && mofTradeReleaseEvents.value?.length > 0
          ? 'mof-calendar'
          : null,
        'dividend-season',
        finmindDerivedEvents.status === 'fulfilled' && finmindDerivedEvents.value?.length > 0
          ? 'finmind-news'
          : null,
        mopsDerivedEvents.status === 'fulfilled' && mopsDerivedEvents.value?.length > 0
          ? 'mops'
          : null,
        geminiEvents.length > 0 ? 'gemini-research' : null,
      ].filter(Boolean),
      ...maintenance.payload(),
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
export function generateRevenueAnnouncementEvents(today, rangeDays, stockCodes) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endKey = addDateOnlyDays(todayKey, rangeDays)
  if (!todayKey || !endKey || endKey < todayKey) return events
  let [year, month] = todayKey.split('-').map(Number)

  while (formatDateOnly(year, month, 1) <= endKey) {
    // 每月 10 號是月營收公布截止日
    const deadline = formatDateOnly(year, month, 10)
    if (deadline && deadline >= todayKey && deadline <= endKey) {
      const previousMonth = new Date(Date.UTC(year, month - 2, 1))
      const monthLabel = `${previousMonth.getUTCFullYear()}/${String(
        previousMonth.getUTCMonth() + 1
      ).padStart(2, '0')}`
      const deadlineLabel = `${month}/10`

      events.push({
        id: `rev-${deadline}`,
        date: deadline,
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: `${deadlineLabel} 公布｜${monthLabel} 月營收`,
        detail:
          stockCodes.length > 0
            ? `${monthLabel} 月營收公布截止 · 關注持股：${stockCodes.join(', ')}`
            : `所有上市櫃公司 ${monthLabel} 月營收公布截止`,
        stocks: stockCodes,
        status: 'pending',
        pred: 'neutral',
        predReason: '月營收是基本面追蹤的定期事件',
        catalystType: 'earnings',
        impact: 'medium',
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

// ── 固定行事曆（FOMC、央行、財報季） ──
function generateFixedCalendarEvents(today, rangeDays) {
  return buildFixedCalendarEvents(resolveTaipeiDateKey(today), rangeDays)
}

// ── 除權息旺季提醒 ──
export function generateDividendSeasonEvents(today, rangeDays, stockCodes) {
  const events = []
  const todayKey = resolveTaipeiDateKey(today)
  const endKey = addDateOnlyDays(todayKey, rangeDays)
  if (!todayKey || !endKey || endKey < todayKey) return events
  const startYear = Number(todayKey.slice(0, 4))
  const endYear = Number(endKey.slice(0, 4))

  for (let year = startYear; year <= endYear; year += 1) {
    const divStart = `${year}-07-01`
    if (divStart >= todayKey && divStart <= endKey) {
      events.push({
        id: `div-season-${year}`,
        date: divStart,
        type: 'dividend',
        eventType: 'ex-dividend',
        source: 'auto-calendar',
        title: `${year} 除權息旺季開始`,
        detail:
          stockCodes.length > 0
            ? `關注持股 ${stockCodes.join(', ')} 的除權息日程與填息機率`
            : '7-8 月為台股除權息旺季，留意高股息股填息表現',
        stocks: stockCodes,
        status: 'pending',
        pred: 'neutral',
        predReason: '除權息旺季，需個別評估填息機率',
        catalystType: 'dividend',
        impact: 'medium',
      })
    }
  }
  return events
}

// ── MOPS 法說會事件 ──
// 2026-06-09 fix: extend the lookback window so recent past conferences (within
// MOPS_CONFERENCE_BACKWARD_DAYS days) also show up in 情報頁. Pre-fix the loop
// only iterated `i = 0..checkDays-1` (future only) so any 法說 that already
// happened was structurally invisible — not just for a single stock, every
// holding suffered the same gap. Now walks past 30 days + future 7 days,
// classifies past events as `status: 'completed'`, and parallelizes per-day
// MOPS fetches via Promise.allSettled to mirror `fetchMopsDerivedEvents` so
// sequential blocking no longer caps TTFB.
export const MOPS_CONFERENCE_FORWARD_DAYS = 7
export const MOPS_CONFERENCE_BACKWARD_DAYS = 30
export async function fetchMopsConferenceEvents(today, rangeDays, stockCodes, req) {
  if (stockCodes.length === 0) return []

  const todayIso = resolveTaipeiDateKey(today)
  // Caller may explicitly pass rangeDays=0 to suppress the future window
  // (lookback-only mode); preserve that intent (Qwen R5). Non-finite values
  // fall back to the default forward bound; positive values are capped to
  // the bound.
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
      const mopsRes = await fetch(mopsUrl, {
        signal: AbortSignal.timeout(3000),
        headers: buildInternalAuthHeaders(),
      })
      if (!mopsRes.ok) return []

      const mopsData = await mopsRes.json()
      const announcements = mopsData.announcements || []
      const relevant = announcements.filter(
        (a) => a.type === 'conference' && (stockCodes.length === 0 || stockCodes.includes(a.code))
      )

      return relevant.map((ann) => ({
        id: `mops-conf-${ann.code}-${dateStr}`,
        date: dateIso,
        type: 'conference',
        eventType: 'earnings',
        source: 'mops',
        title: `${ann.name}(${ann.code}) 法說會`,
        detail: ann.title,
        stocks: [ann.code],
        status: isPast ? 'completed' : 'pending',
        // Past events have no forward-looking prediction semantics — null pred
        // prevents downstream UI / ML pipelines from treating a finished event
        // as still-pending sentiment (Qwen R5 data-hallucination guard).
        pred: isPast ? null : 'neutral',
        predReason: isPast ? '法說會已舉行' : '法說會結果待觀察',
        catalystType: 'conference',
        impact: 'high',
      }))
    } catch {
      // Skip failed dates silently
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

function buildCalendarEventDedupeKey(event) {
  return [
    String(event?.date || ''),
    String(event?.eventType || event?.type || ''),
    String(event?.title || ''),
    (Array.isArray(event?.stocks) ? event.stocks : []).join(','),
  ].join('|')
}

export function dedupeCalendarEvents(events) {
  const seen = new Set()
  const rows = []

  for (const event of Array.isArray(events) ? events : []) {
    const key = buildCalendarEventDedupeKey(event)
    if (!key || seen.has(key)) continue
    seen.add(key)
    rows.push(event)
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

export async function loadGeminiCalendarEvents(today, rangeDays, stockCodes = []) {
  try {
    const fs = await import('fs')
    const path = await import('path')
    const geminiDir = path.join(process.cwd(), 'docs/gemini-research')
    const files = fs.readdirSync(geminiDir)
    const eventFile = files
      .filter((file) => file.startsWith('event-calendar-') && file.endsWith('.json'))
      .sort()
      .pop()

    if (!eventFile) return []

    const filePath = path.join(geminiDir, eventFile)
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    return mapGeminiFactsToEvents(data?.facts || [], today, rangeDays, stockCodes)
  } catch (error) {
    console.warn('Gemini event file load error:', error.message)
    return []
  }
}

export default withApiAuth(handler)
