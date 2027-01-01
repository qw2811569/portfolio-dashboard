import { withApiAuth } from './_lib/auth-middleware.js'
import { getCachedResponse, setCachedResponse } from './_lib/cache.js'
import { queryFinMindDataset } from './_lib/finmind-governor.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from './_lib/finmind-maintenance.js'
import { detectMopsHtmlThrottle } from './_lib/mops-throttle-detect.js'
import { classifyFetchFailure, retryWithBackoff } from './_lib/retry-with-backoff.js'
import { recordSilentDrop } from './_lib/silentDropLog.js'
import {
  createStockDataSource,
  isSourceProvenance,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from '../src/lib/dataAdapters/sourceAdapter.js'
import { isoToRocYear, rocYmdToIso } from '../src/lib/rocDate.js'

const MOPS_FAILED_FALLBACK_REASON = 'mops-failed'
const MOPS_EMPTY_FALLBACK_REASON = 'mops-empty'
const MOPS_REVENUE_ENDPOINT = 'https://mops.twse.com.tw/mops/web/ajax_t05st10_ifrs'
const MOPS_FETCH_METHOD = 'POST'
const MOPS_FETCH_TIMEOUT_MS = 8000

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
]

const TAG_CELL_REGEX = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi
const TAG_ROW_REGEX = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi

function sleep(ms) {
  if (process.env.VITEST) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function retrySleep(ms) {
  if (process.env.VITEST) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function toFiniteStatus(value) {
  const status = Number(value?.status ?? value?.statusCode ?? value?.response?.status)
  return Number.isFinite(status) ? status : null
}

function createMopsFetchError(message, fields = {}) {
  const error = new Error(message)
  Object.assign(error, fields)
  return error
}

function classifyMopsFetchFailure(failure) {
  const status = toFiniteStatus(failure)
  if (status === 429 || failure?.reason === 'mops-html-throttle') return 'mops-html-throttle'
  if (status != null && status >= 500 && status <= 599) return 'mops-5xx'
  if (status != null && status >= 400 && status <= 499) return 'mops-4xx'

  const classification = classifyFetchFailure(failure)
  if (classification === 'throttle') return 'mops-html-throttle'
  if (classification === 'timeout') return 'mops-timeout'
  if (classification === 'dns') return 'mops-network'

  const text = `${failure?.reason || ''} ${failure?.code || ''} ${failure?.message || ''}`
  if (/network|socket|fetch failed|econnreset|econnrefused|enotfound|eai_again|dns/i.test(text)) {
    return 'mops-network'
  }

  return 'mops-other'
}

function getMopsRetryAttemptCap(reason) {
  if (reason === 'mops-5xx') return 3
  if (reason === 'mops-html-throttle' || reason === 'mops-timeout' || reason === 'mops-network') {
    return 2
  }
  return 1
}

function shouldRetryMopsFailure(failure) {
  const reason = classifyMopsFetchFailure(failure)
  const attempts = Number(failure?.attempts) || 1
  return attempts < getMopsRetryAttemptCap(reason)
}

function resolveMopsRetryDelayMs(attempt, failure, { random = Math.random } = {}) {
  const reason = classifyMopsFetchFailure(failure)
  const jitterMs = Math.floor(random() * 500)
  if (reason === 'mops-html-throttle') return 5000 + jitterMs
  if (reason === 'mops-5xx') return (attempt <= 1 ? 1000 : 3000) + jitterMs
  if (reason === 'mops-timeout' || reason === 'mops-network') return 1000 + jitterMs
  return 0
}

function attachMopsFetchMetadata(error, fields = {}) {
  if (!error || typeof error !== 'object') return createMopsFetchError(String(error), fields)
  Object.assign(error, fields)
  return error
}

function decodeHtml(value = '') {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function stripHtml(value = '') {
  return decodeHtml(value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeStockCode(value = '') {
  return String(value || '')
    .trim()
    .match(/\d{4,6}[A-Z]?L?/i)?.[0]
}

function parseNumberCell(value = '') {
  const normalized = String(value || '')
    .replace(/[,\s]/g, '')
    .replace(/元/g, '')
    .trim()
  if (!normalized || normalized === '--' || normalized === '-') return null
  const number = Number(normalized)
  return Number.isFinite(number) ? number : null
}

function parsePercentCell(value = '') {
  const normalized = String(value || '')
    .replace(/[%％]/g, '')
    .replace(/[,\s]/g, '')
    .trim()
  if (!normalized || normalized === '--' || normalized === '-') return null
  const number = Number(normalized)
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null
}

function formatRevenueMonth(year, month) {
  return `${year}/${String(month).padStart(2, '0')}`
}

function formatRevenuePeriod(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}`
}

function previousRevenuePeriod(year, month) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 2, 1))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
  }
}

function getMopsUnitMultiplier(html = '') {
  // 仟元 and 千元 are interchangeable in MOPS HTML for "thousands"; matching only
  // 仟元 would leave a 千元-variant page 1000× under-reported (Qwen 7c catch).
  return /單位[：:]\s*(?:新台幣)?[仟千]元/.test(String(html || '')) ? 1000 : 1
}

function multiplyUnit(value, multiplier = 1) {
  return value == null ? null : value * multiplier
}

function parseHiddenInputValue(html = '', name = '') {
  const pattern = new RegExp(
    `<input[^>]+name=['"]${name}['"][^>]+value=['"]([^'"]*)['"]|<input[^>]+value=['"]([^'"]*)['"][^>]+name=['"]${name}['"]`,
    'i'
  )
  const match = String(html || '').match(pattern)
  return String(match?.[1] || match?.[2] || '').trim()
}

function parseMopsDetailPeriod(html = '') {
  const match = String(html || '').match(/民國\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月/)
  if (!match) return null
  const month = Number(match[2])
  const iso = rocYmdToIso(Number(match[1]), month, 1)
  const year = iso ? Number.parseInt(iso.slice(0, 4), 10) : Number.NaN
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null
  return { year, month, period: formatRevenuePeriod(year, month) }
}

function parseMopsCompanyName(html = '') {
  const text = stripHtml(String(html || '').match(/本資料由[\s\S]*?公司提供/)?.[0] || '')
  return (
    text
      .replace(/^本資料由\s*/, '')
      .replace(/\(.*?\)/g, '')
      .replace(/公司提供$/, '')
      .trim() || ''
  )
}

function findDetailRowValue(rows = [], label = '', occurrence = 1) {
  let seen = 0
  for (const rowHtml of rows) {
    const cells = extractRowCells(rowHtml)
    if (cells[0] !== label) continue
    seen += 1
    if (seen === occurrence) return cells[1] || ''
  }
  return ''
}

function roundPercent(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null
}

function calculatePercentChange(current, previous) {
  if (current == null || previous == null || previous === 0) return null
  return roundPercent(((current - previous) / previous) * 100)
}

function parseMopsRevenueDetailHtml(html, { code = '', year = null, month = null } = {}) {
  const source = String(html || '')
  if (!/營業收入淨額/.test(source) || !/本月/.test(source)) return null

  const hiddenCode = parseHiddenInputValue(source, 'Q1V') || parseHiddenInputValue(source, 'compID')
  const expectedCode = String(code || '').trim()
  if (expectedCode && hiddenCode && hiddenCode !== expectedCode) return null

  const detailPeriod = parseMopsDetailPeriod(source)
  if (!detailPeriod) return null
  if (Number.isFinite(Number(year)) && Number(year) !== detailPeriod.year) return null
  if (Number.isFinite(Number(month)) && Number(month) !== detailPeriod.month) return null

  const rows = Array.from(source.matchAll(TAG_ROW_REGEX)).map((match) => match[0])
  const multiplier = getMopsUnitMultiplier(source)
  const revenue = multiplyUnit(parseNumberCell(findDetailRowValue(rows, '本月')), multiplier)
  const lastYearRevenue = multiplyUnit(
    parseNumberCell(findDetailRowValue(rows, '去年同期')),
    multiplier
  )
  const revenueYoY =
    parsePercentCell(findDetailRowValue(rows, '增減百分比', 1)) ??
    calculatePercentChange(revenue, lastYearRevenue)
  const cumulativeRevenue = multiplyUnit(
    parseNumberCell(findDetailRowValue(rows, '本年累計')),
    multiplier
  )
  const lastYearCumulativeRevenue = multiplyUnit(
    parseNumberCell(findDetailRowValue(rows, '去年累計')),
    multiplier
  )
  const cumulativeYoY =
    parsePercentCell(findDetailRowValue(rows, '增減百分比', 2)) ??
    calculatePercentChange(cumulativeRevenue, lastYearCumulativeRevenue)

  if (revenue == null) return null

  return {
    available: true,
    code: hiddenCode || expectedCode,
    name: parseMopsCompanyName(source),
    period: detailPeriod.period,
    revenue,
    lastYearRevenue,
    revenueYoY,
    revenueMoM: null,
    cumulativeRevenue,
    cumulativeYoY,
    reason: 'insufficient-history',
  }
}

function normalizeMopsFallbackReason(result, degraded) {
  if (!degraded) return null
  const rawReason = result?.fallbackReason || result?.reason || result?.source
  const normalized = normalizeFallbackReason(rawReason)
  const rawText = String(rawReason || '')
  if (
    normalized === MOPS_FAILED_FALLBACK_REASON ||
    (/mops/i.test(rawText) &&
      /responded|回應錯誤|http-5xx|5\d{2}|timeout|socket|network|fetch|request failed/i.test(
        rawText
      ))
  ) {
    return MOPS_FAILED_FALLBACK_REASON
  }
  return normalized
}

// SWEEP-40: single source of truth for revenue provenance so the canonical `value`
// object and the `provenance` object can't drift apart. The old bug: a degraded
// FinMind fallback still had `buildCanonicalRevenueValue` hardcode `source:'mops'`
// / `freshness:'fresh'` (mislabelling a backup as fresh official MOPS data all the
// way into the daily-analysis AI prompt), while `withMopsRevenueProvenance` computed
// the honest 'finmind'/'fallback'. `valueSource` = who actually supplied the number;
// `provenanceSource` preserves the prior route-state semantics.
function resolveMopsRevenueProvenance(payload = {}) {
  const degraded = payload?.degraded === true
  const sourceText = String(payload?.source || '').trim()
  const fallbackReason = normalizeMopsFallbackReason(payload, degraded)
  const valueSource = !degraded ? 'mops' : /finmind/i.test(sourceText) ? 'finmind' : 'fallback'
  const provenanceSource =
    fallbackReason === MOPS_FAILED_FALLBACK_REASON
      ? 'fallback'
      : degraded && /finmind/i.test(sourceText)
        ? 'finmind'
        : degraded && /fallback|degraded/i.test(sourceText)
          ? 'fallback'
          : 'mops'
  const freshness = degraded ? 'fallback' : 'fresh'
  return { degraded, valueSource, provenanceSource, freshness, fallbackReason }
}

function buildRevenueFallbackWindow(year, month) {
  const start = new Date(Date.UTC(year, month - 1, 1))
  const end = new Date(Date.UTC(year, month + 1, 15))
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  }
}

export function withMopsRevenueProvenance(result, { cached = false } = {}) {
  const fetchedAt = String(result?.fetchedAt || '').trim() || new Date().toISOString()
  if (result?.freshness === 'unpublished' || result?.value === null) {
    return {
      ...(result && typeof result === 'object' ? result : {}),
      provenance: normalizeSourceProvenance({
        source: 'mops',
        fetchedAt,
        freshness: 'unpublished',
        preliminary: true,
        fallbackReason: result?.reason || result?.fallbackReason || 'unpublished',
      }),
    }
  }

  const degraded = result?.degraded === true
  const fallbackReason = normalizeMopsFallbackReason(result, degraded)
  const existingProvenance =
    isSourceProvenance(result?.provenance) && fallbackReason !== MOPS_FAILED_FALLBACK_REASON
      ? result.provenance
      : null
  if (existingProvenance) {
    return {
      ...(result && typeof result === 'object' ? result : {}),
      provenance: normalizeSourceProvenance({
        ...existingProvenance,
        freshness: cached ? 'cached' : existingProvenance.freshness,
      }),
    }
  }

  const { provenanceSource } = resolveMopsRevenueProvenance(result)

  return {
    ...(result && typeof result === 'object' ? result : {}),
    provenance: normalizeSourceProvenance({
      source: provenanceSource,
      fetchedAt,
      freshness: cached ? 'cached' : degraded ? 'fallback' : 'live',
      preliminary: false,
      fallbackReason,
    }),
  }
}

function extractRowCells(rowHtml = '') {
  return Array.from(String(rowHtml || '').matchAll(TAG_CELL_REGEX))
    .map((match) => stripHtml(match[1]))
    .filter(Boolean)
}

export function parseRevenueRowCells(cells = [], { code = '', unitMultiplier = 1 } = {}) {
  const rowCodeIndex = cells.findIndex((cell) => isCodeMatch(cell, code))
  if (rowCodeIndex < 0) return null

  const multiplier = Number(unitMultiplier) === 1000 ? 1000 : 1
  const revenue = multiplyUnit(parseNumberCell(cells[rowCodeIndex + 2]), multiplier)
  const lastMonthRevenue = multiplyUnit(parseNumberCell(cells[rowCodeIndex + 3]), multiplier)
  const lastYearRevenue = multiplyUnit(parseNumberCell(cells[rowCodeIndex + 4]), multiplier)
  const revenueMoM =
    parsePercentCell(cells[rowCodeIndex + 5]) ??
    (revenue != null && lastMonthRevenue
      ? Math.round(((revenue - lastMonthRevenue) / lastMonthRevenue) * 10000) / 100
      : null)
  const revenueYoY =
    parsePercentCell(cells[rowCodeIndex + 6]) ??
    (revenue != null && lastYearRevenue
      ? Math.round(((revenue - lastYearRevenue) / lastYearRevenue) * 10000) / 100
      : null)
  const cumulativeRevenue = multiplyUnit(parseNumberCell(cells[rowCodeIndex + 7]), multiplier)
  const lastYearCumulativeRevenue = multiplyUnit(
    parseNumberCell(cells[rowCodeIndex + 8]),
    multiplier
  )
  const cumulativeYoY =
    parsePercentCell(cells[rowCodeIndex + 9]) ??
    (cumulativeRevenue != null && lastYearCumulativeRevenue
      ? Math.round(
          ((cumulativeRevenue - lastYearCumulativeRevenue) / lastYearCumulativeRevenue) * 10000
        ) / 100
      : null)

  if (revenue == null) return null

  return {
    available: true,
    code: cells[rowCodeIndex],
    name: cells[rowCodeIndex + 1] || '',
    revenue,
    revenueYoY,
    revenueMoM,
    cumulativeRevenue,
    cumulativeYoY,
  }
}

function isCodeMatch(cell, expectedCode) {
  if (!cell || !expectedCode) return false
  return String(cell).trim() === String(expectedCode).trim()
}

export function parseMopsRevenueHtml(html, { code = '', year = null, month = null } = {}) {
  if (/資料庫中查無需求資料|查無需求資料|尚無資料/.test(String(html || ''))) {
    return {
      available: false,
      reason: 'unpublished',
    }
  }

  const detail = parseMopsRevenueDetailHtml(html, { code, year, month })
  if (detail) return detail

  const source = String(html || '')
  const unitMultiplier = getMopsUnitMultiplier(source)
  const rows = Array.from(source.matchAll(TAG_ROW_REGEX)).map((match) => match[0])

  for (const rowHtml of rows) {
    const parsed = parseRevenueRowCells(extractRowCells(rowHtml), { code, unitMultiplier })
    if (parsed) {
      return {
        ...parsed,
        ...(parsed.revenueMoM == null ? { reason: 'insufficient-history' } : {}),
      }
    }
  }

  return {
    available: false,
    reason: '找不到對應公司的月營收列',
  }
}

export function mapFinMindRevenueFallback(row, { year, month } = {}) {
  const rowYear = Number(row?.revenue_year ?? row?.revenueYear)
  const rowMonth = Number(row?.revenue_month ?? row?.revenueMonth)
  if (!Number.isFinite(rowYear) || !Number.isFinite(rowMonth)) return null
  if (rowYear !== Number(year) || rowMonth !== Number(month)) return null

  return {
    available: true,
    revenue: parseNumberCell(row?.revenue),
    revenueYoY: parsePercentCell(row?.revenue_year_growth_rate ?? row?.revenueYoY),
    revenueMoM: parsePercentCell(row?.revenue_month_growth_rate ?? row?.revenueMoM),
    cumulativeRevenue: parseNumberCell(
      row?.accumulated_revenue ??
        row?.accumulate_revenue ??
        row?.cumulative_revenue ??
        row?.cumulativeRevenue
    ),
    cumulativeYoY: parsePercentCell(
      row?.accumulated_revenue_growth_rate ??
        row?.accumulate_growth_rate ??
        row?.cumulative_yoy ??
        row?.cumulativeYoY
    ),
  }
}

async function fetchMopsRevenueHtml({ code, year, month }) {
  const startedAt = Date.now()

  try {
    return await retryWithBackoff(
      async () => {
        await sleep(1000 + Math.floor(Math.random() * 1000))

        const attemptStartedAt = Date.now()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), MOPS_FETCH_TIMEOUT_MS)
        const userAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]
        const rocYear = isoToRocYear(Number(year))
        if (rocYear == null) {
          throw createMopsFetchError(`Invalid MOPS revenue year: ${year}`, {
            status: 400,
            endpoint: MOPS_REVENUE_ENDPOINT,
            method: MOPS_FETCH_METHOD,
            durationMs: 0,
            timeoutMs: MOPS_FETCH_TIMEOUT_MS,
          })
        }

        try {
          const response = await fetch(MOPS_REVENUE_ENDPOINT, {
            method: MOPS_FETCH_METHOD,
            signal: controller.signal,
            headers: {
              'User-Agent': userAgent,
              'Content-Type': 'application/x-www-form-urlencoded',
              Referer: 'https://mops.twse.com.tw/mops/web/t05st10_ifrs',
              Accept: 'text/html,application/xhtml+xml',
              'Accept-Language': 'zh-TW,zh;q=0.9',
            },
            body: new URLSearchParams({
              encodeURIComponent: 1,
              step: 1,
              firstin: 1,
              off: 1,
              queryName: 'co_id',
              inpuType: 'co_id',
              TYPEK: 'all',
              isnew: 'false',
              co_id: code,
              year: String(rocYear),
              month: String(month).padStart(2, '0'),
            }).toString(),
          })
          const durationMs = Date.now() - attemptStartedAt

          if (!response.ok) {
            throw createMopsFetchError(`MOPS 回應錯誤：${response.status}`, {
              status: response.status,
              endpoint: MOPS_REVENUE_ENDPOINT,
              method: MOPS_FETCH_METHOD,
              durationMs,
              timeoutMs: MOPS_FETCH_TIMEOUT_MS,
            })
          }

          const html = await response.text()
          if (detectMopsHtmlThrottle(html)) {
            throw createMopsFetchError('MOPS HTML throttle page detected', {
              reason: 'mops-html-throttle',
              status: response.status,
              endpoint: MOPS_REVENUE_ENDPOINT,
              method: MOPS_FETCH_METHOD,
              durationMs: Date.now() - attemptStartedAt,
              timeoutMs: MOPS_FETCH_TIMEOUT_MS,
            })
          }

          return html
        } catch (error) {
          const durationMs = Date.now() - attemptStartedAt
          if (controller.signal.aborted) {
            throw createMopsFetchError(`MOPS request timed out after ${MOPS_FETCH_TIMEOUT_MS}ms`, {
              reason: 'timeout',
              endpoint: MOPS_REVENUE_ENDPOINT,
              method: MOPS_FETCH_METHOD,
              durationMs,
              timeoutMs: MOPS_FETCH_TIMEOUT_MS,
              cause: error,
            })
          }

          throw attachMopsFetchMetadata(error, {
            endpoint: error?.endpoint || MOPS_REVENUE_ENDPOINT,
            method: error?.method || MOPS_FETCH_METHOD,
            durationMs: error?.durationMs ?? durationMs,
            timeoutMs: error?.timeoutMs ?? MOPS_FETCH_TIMEOUT_MS,
            reason: error?.reason || 'network',
          })
        } finally {
          clearTimeout(timer)
        }
      },
      {
        maxAttempts: 3,
        shouldRetry: shouldRetryMopsFailure,
        resolveDelayMs: resolveMopsRetryDelayMs,
        sleep: retrySleep,
        minSpacingMs: 0,
      }
    )
  } catch (error) {
    if (error && typeof error === 'object') {
      error.reason = classifyMopsFetchFailure(error)
      error.durationMs = Date.now() - startedAt
    }
    throw error
  }
}

async function loadFinMindRevenueFallback({ code, year, month }) {
  const { startDate, endDate } = buildRevenueFallbackWindow(Number(year), Number(month))
  const rows = await queryFinMindDataset('revenue', {
    code,
    startDate,
    endDate,
    timeoutMs: 5000,
  })

  return (Array.isArray(rows) ? rows : [])
    .map((row) => mapFinMindRevenueFallback(row, { year, month }))
    .find((item) => item?.available && item.revenue != null)
}

function getRevenuePublishWindow(year, month) {
  const publishMonth = Number(month) === 12 ? 1 : Number(month) + 1
  const publishYear = Number(month) === 12 ? Number(year) + 1 : Number(year)
  return {
    label: `${publishMonth}/1-10`,
    start: new Date(Date.UTC(publishYear, publishMonth - 1, 1, 0, 0, 0)),
    end: new Date(Date.UTC(publishYear, publishMonth - 1, 10, 15, 59, 59)),
  }
}

function isBeforePublishWindowClose(year, month, now = new Date()) {
  const window = getRevenuePublishWindow(year, month)
  const nowDate = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(nowDate.getTime())) return false
  return nowDate <= window.end
}

async function computeMopsRevenueMoM({ code, year, month, revenue }) {
  if (revenue == null) return null
  const previous = previousRevenuePeriod(year, month)
  const previousHtml = await fetchMopsRevenueHtml({
    code,
    year: previous.year,
    month: previous.month,
  })
  const previousParsed = parseMopsRevenueHtml(previousHtml, {
    code,
    year: previous.year,
    month: previous.month,
  })
  if (!previousParsed?.available || previousParsed.revenue == null) return null
  return calculatePercentChange(revenue, previousParsed.revenue)
}

function buildCanonicalRevenueValue(payload = {}) {
  if (payload.revenue == null) return null
  const { valueSource, freshness } = resolveMopsRevenueProvenance(payload)
  return {
    value: payload.revenue,
    revenue: payload.revenue,
    revenueYoY: payload.revenueYoY ?? null,
    revenueMoM: payload.revenueMoM ?? null,
    period: payload.period || payload.revenuePeriod || null,
    fetchedAt: payload.fetchedAt || null,
    source: valueSource,
    freshness,
  }
}

export async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const stockId = normalizeStockCode(req.query?.stockId)
  const year = String(req.query?.year || '').trim()
  const month = String(req.query?.month || '').trim()

  if (!stockId) {
    return res.status(400).json({ error: '缺少 stockId 參數' })
  }

  if (!/^\d{4}$/.test(year)) {
    return res.status(400).json({ error: '年份格式錯誤，請使用 YYYY 格式' })
  }

  if (!/^\d{1,2}$/.test(month) || Number(month) < 1 || Number(month) > 12) {
    return res.status(400).json({ error: '月份格式錯誤，請使用 1-12' })
  }

  const monthNum = Number(month)
  const cacheKey = `mops-revenue-${stockId}-${year}-${monthNum}`
  const cached = getCachedResponse(cacheKey)
  if (cached) {
    return res.status(200).json(withMopsRevenueProvenance(cached, { cached: true }))
  }

  let payload = null
  let degraded = false
  let reason = ''
  let mopsFailed = false

  try {
    const html = await fetchMopsRevenueHtml({ code: stockId, year, month: monthNum })
    const parsed = parseMopsRevenueHtml(html, {
      code: stockId,
      year: Number(year),
      month: monthNum,
    })
    if (parsed.available) {
      let revenueMoM = parsed.revenueMoM
      if (revenueMoM == null) {
        try {
          revenueMoM = await computeMopsRevenueMoM({
            code: stockId,
            year: Number(year),
            month: monthNum,
            revenue: parsed.revenue,
          })
        } catch {
          revenueMoM = null
        }
      }
      payload = {
        stockId,
        year,
        month: monthNum,
        revenueMonth: formatRevenueMonth(Number(year), monthNum),
        period: parsed.period || formatRevenuePeriod(Number(year), monthNum),
        source: 'MOPS',
        freshness: 'fresh',
        degraded: false,
        ...parsed,
        revenueMoM,
        reason: revenueMoM == null ? 'insufficient-history' : null,
      }
    } else if (
      parsed.reason === 'unpublished' &&
      isBeforePublishWindowClose(Number(year), monthNum, new Date())
    ) {
      const fetchedAt = new Date().toISOString()
      const unpublishedResult = withMopsRevenueProvenance({
        stockId,
        year,
        month: monthNum,
        revenueMonth: formatRevenueMonth(Number(year), monthNum),
        period: formatRevenuePeriod(Number(year), monthNum),
        available: false,
        value: null,
        revenue: null,
        revenueYoY: null,
        revenueMoM: null,
        cumulativeRevenue: null,
        cumulativeYoY: null,
        source: 'MOPS',
        degraded: false,
        freshness: 'unpublished',
        reason: 'before-publish-window',
        fallbackReason: 'before-publish-window',
        fetchedAt,
      })
      setCachedResponse(cacheKey, unpublishedResult, 6 * 60 * 60)
      return res.status(200).json(unpublishedResult)
    } else {
      reason = MOPS_EMPTY_FALLBACK_REASON
      degraded = true
    }
  } catch (error) {
    mopsFailed = true
    degraded = true
    reason = MOPS_FAILED_FALLBACK_REASON
    await recordSilentDrop(
      {
        context: 'mops-revenue.fetchMopsRevenueHtml',
        source: 'mops',
        reason: classifyMopsFetchFailure(error),
        status: toFiniteStatus(error),
        endpoint: error?.endpoint || MOPS_REVENUE_ENDPOINT,
        method: error?.method || MOPS_FETCH_METHOD,
        attempts: error?.attempts,
        durationMs: error?.durationMs,
        timeoutMs: error?.timeoutMs || MOPS_FETCH_TIMEOUT_MS,
        code: stockId,
        dataset: 'mops-revenue',
        error,
      },
      { quiet: true }
    )
  }

  /** PD-8: the FinMind fallback was refused by the Sunday 00:00–07:00 (Asia/Taipei) window */
  let finmindMaintenance = null
  if (!payload) {
    try {
      const fallback = await loadFinMindRevenueFallback({ code: stockId, year, month: monthNum })
      if (fallback) {
        payload = {
          stockId,
          year,
          month: monthNum,
          revenueMonth: formatRevenueMonth(Number(year), monthNum),
          source: 'FinMind fallback',
          degraded: true,
          fallbackReason:
            normalizeFallbackReason(reason) || (mopsFailed ? MOPS_FAILED_FALLBACK_REASON : null),
          ...fallback,
        }
      }
    } catch (fallbackError) {
      if (isFinMindMaintenanceError(fallbackError)) {
        // the MOPS outcome (failure reason / empty) stays the primary reason and stays visible
        finmindMaintenance = {
          reason: FINMIND_MAINTENANCE_REASON,
          label: FINMIND_MAINTENANCE_LABEL,
          resumeAt: fallbackError.resumeAt || null,
        }
      } else reason = reason || fallbackError?.message || 'FinMind revenue fallback failed'
    }
  }

  const result = payload || {
    stockId,
    year,
    month: monthNum,
    revenueMonth: formatRevenueMonth(Number(year), monthNum),
    available: false,
    revenue: null,
    revenueYoY: null,
    revenueMoM: null,
    cumulativeRevenue: null,
    cumulativeYoY: null,
    source: 'fallback',
    degraded: true,
    reason: reason || '月營收資料暫不可用',
    fallbackReason:
      normalizeFallbackReason(reason) ||
      (mopsFailed ? MOPS_FAILED_FALLBACK_REASON : MOPS_EMPTY_FALLBACK_REASON),
  }

  result.fetchedAt = new Date().toISOString()
  if (result.available && result.revenue != null) {
    result.period = result.period || formatRevenuePeriod(Number(year), monthNum)
    // SWEEP-40: honest freshness — a degraded FinMind fallback is 'fallback', not 'fresh'.
    const { freshness: revenueFreshness } = resolveMopsRevenueProvenance(result)
    result.freshness = result.degraded ? revenueFreshness : result.freshness || 'fresh'
    result.value = buildCanonicalRevenueValue(result)
  }
  if (finmindMaintenance) result.finmindMaintenance = finmindMaintenance
  const enrichedResult = withMopsRevenueProvenance(result)
  // SWEEP-40: degraded fallbacks re-attempt the official MOPS source soon (6h, like
  // unpublished) instead of pinning a mislabelled backup response for 30 days.
  // PD-8 R2: a response shaped by FinMind maintenance is NOT cached — the first request at 07:00 refetches
  // (a TTL floor had kept the maintenance response until 07:01). MOPS is asked again per request meanwhile.
  const revenueCacheTtlSeconds = result.degraded ? 6 * 60 * 60 : 30 * 24 * 60 * 60
  if (!finmindMaintenance) setCachedResponse(cacheKey, enrichedResult, revenueCacheTtlSeconds)
  return res.status(200).json(enrichedResult)
}

export default withApiAuth(handler)

export const mopsRevenueSourceAdapter = createStockDataSource({
  name: 'mops:revenue',
  source: 'mops',
  canSatisfy(query) {
    return Boolean(
      String(query?.stockId || query?.code || '').trim() &&
      /^\d{4}$/.test(String(query?.year || '').trim()) &&
      /^\d{1,2}$/.test(String(query?.month || '').trim())
    )
  },
  async fetch(query) {
    const fetchImpl = query?.fetchImpl || fetch
    const origin = String(query?.origin || query?.baseUrl || 'http://127.0.0.1:3002').trim()
    const searchParams = new URLSearchParams({
      stockId: String(query?.stockId || query?.code || '').trim(),
      year: String(query?.year || '').trim(),
      month: String(query?.month || '').trim(),
    })
    const url = new URL('/api/mops-revenue', origin)
    for (const [key, value] of searchParams.entries()) url.searchParams.set(key, value)
    const response = await fetchImpl(url)
    if (!response.ok) throw new Error(`MOPS revenue adapter failed (${response.status})`)
    return withMopsRevenueProvenance(await response.json())
  },
})
