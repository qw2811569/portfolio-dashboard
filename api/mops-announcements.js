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
import {
  classifyNewsSource,
  readNewsSourceQualityMode,
  shouldEnforceNewsSourceQuality,
} from '../src/lib/newsSourceQuality.js'
import { isoToRocYear } from '../src/lib/rocDate.js'

const MOPS_FAILED_FALLBACK_REASON = 'mops-failed'
const MOPS_EMPTY_FALLBACK_REASON = 'mops-empty'
const MOPS_ANNOUNCEMENTS_ENDPOINT = 'https://mops.twse.com.tw/mops/web/ajax_t05st01'
const MOPS_FETCH_METHOD = 'POST'
const MOPS_FETCH_TIMEOUT_MS = 8000

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
]

const ANNOUNCEMENT_TYPES = {
  營收: 'revenue',
  股利: 'dividend',
  配息: 'dividend',
  除權: 'dividend',
  除息: 'dividend',
  董事: 'corporate',
  股東: 'shareholder',
  增資: 'corporate',
  併購: 'corporate',
  法說: 'conference',
  法人說明會: 'conference',
  重訊: 'material',
}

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

export function inferAnnouncementType(title = '') {
  for (const [keyword, type] of Object.entries(ANNOUNCEMENT_TYPES)) {
    if (String(title || '').includes(keyword)) return type
  }
  return 'other'
}

export function normalizeAnnouncementDateInput(value) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})(?:[-\/]?)(\d{2})(?:[-\/]?)(\d{2})$/)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return `${match[1]}${match[2]}${match[3]}`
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

function normalizeCodeList(value) {
  return Array.from(
    new Set(
      String(value || '')
        .split(',')
        .map((item) => item.trim().match(/\d{4,6}[A-Z]?L?/i)?.[0] || '')
        .filter(Boolean)
    )
  )
}

function buildAllowedCodeSet(codes = []) {
  return codes.length > 0 ? new Set(codes) : null
}

export function withMopsAnnouncementsProvenance(result, { cached = false } = {}) {
  const fetchedAt = String(result?.fetchedAt || '').trim() || new Date().toISOString()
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

  const sourceText = String(result?.source || '').trim()
  const provenanceSource =
    fallbackReason === MOPS_FAILED_FALLBACK_REASON
      ? 'fallback'
      : degraded && /finmind/i.test(sourceText)
        ? 'finmind'
        : degraded && /fallback|degraded/i.test(sourceText)
          ? 'fallback'
          : 'mops'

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

export function parseAnnouncementCells(cells = []) {
  const codeIndex = cells.findIndex((cell) => /^\d{4,6}[A-Z]?L?$/.test(cell))
  if (codeIndex < 0) return null

  const code = cells[codeIndex]
  const time = cells.find((cell) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(cell)) || ''
  const nameCandidate = cells[codeIndex + 1] || ''
  const name =
    nameCandidate && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(nameCandidate) ? nameCandidate : ''

  const titleCandidates = cells.filter(
    (cell) =>
      cell !== code &&
      cell !== name &&
      cell !== time &&
      !/^(是|否|N\/A|詳細資料)$/i.test(cell) &&
      cell.length >= 4
  )
  const title =
    titleCandidates.slice().sort((left, right) => {
      const leftScore =
        (/(法說|營收|股東|董事|重訊|併購|增資|除息|除權|股利)/.test(left) ? 1000 : 0) + left.length
      const rightScore =
        (/(法說|營收|股東|董事|重訊|併購|增資|除息|除權|股利)/.test(right) ? 1000 : 0) +
        right.length
      return rightScore - leftScore
    })[0] || ''

  if (!title) return null

  return {
    code,
    name,
    time,
    title,
    type: inferAnnouncementType(title),
  }
}

export function parseMopsAnnouncementHtml(html, { allowedCodes = [] } = {}) {
  const allowedCodeSet = buildAllowedCodeSet(allowedCodes)
  const rows = Array.from(String(html || '').matchAll(TAG_ROW_REGEX)).map((match) => match[0])
  const announcements = []
  const seen = new Set()

  for (const rowHtml of rows) {
    const cells = extractRowCells(rowHtml)
    const parsed = parseAnnouncementCells(cells)
    if (!parsed) continue
    if (allowedCodeSet && !allowedCodeSet.has(parsed.code)) continue

    const key = `${parsed.code}::${parsed.time}::${parsed.title}`
    if (seen.has(key)) continue
    seen.add(key)
    announcements.push(parsed)
  }

  return announcements
}

function formatDateForFinMind(date = '') {
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
}

export function mapFinMindAnnouncementFallbackRows(
  rows = [],
  { code = '', date = '', qualityMode = readNewsSourceQualityMode(process.env) } = {}
) {
  const targetDate = formatDateForFinMind(date)
  const announcements = []
  const seen = new Set()
  const sourceRows = Array.isArray(rows) ? rows : []
  const filteredRows = shouldEnforceNewsSourceQuality(qualityMode)
    ? sourceRows.filter(
        (row) =>
          classifyNewsSource({
            url: row?.link,
            publisherUrl: row?.publisherUrl,
            source: row?.source || 'finmind-fallback',
            title: row?.title,
          }).tier !== 'hard'
      )
    : sourceRows

  for (const row of filteredRows) {
    const rowDate = String(row?.date || '')
      .trim()
      .slice(0, 10)
    const title = String(row?.title || '').trim()
    if (!title || rowDate !== targetDate) continue

    const itemCode =
      String(row?.stock_id || row?.stockId || code || '')
        .trim()
        .match(/\d{4,6}[A-Z]?L?/i)?.[0] || ''
    if (!itemCode) continue

    const key = `${itemCode}::${title}`
    if (seen.has(key)) continue
    seen.add(key)

    announcements.push({
      code: itemCode,
      name: String(row?.stock_name || row?.stockName || '').trim(),
      title,
      time: '',
      type: inferAnnouncementType(title),
      source: 'finmind-fallback',
      link: String(row?.link || '').trim() || null,
    })
  }

  return announcements
}

async function loadFinMindAnnouncementFallback(codes = [], date = '', maintenance = null) {
  const announcements = []
  for (const code of codes) {
    try {
      const rows = await queryFinMindDataset('news', {
        code,
        startDate: formatDateForFinMind(date),
        endDate: formatDateForFinMind(date),
        timeoutMs: 5000,
      })
      announcements.push(...mapFinMindAnnouncementFallbackRows(rows, { code, date }))
    } catch (error) {
      // PD-8: the Sunday 00:00–07:00 (Asia/Taipei) refusal is recorded, not logged as a failure
      if (maintenance && isFinMindMaintenanceError(error)) {
        maintenance.hit = true
        maintenance.resumeAt = maintenance.resumeAt || error.resumeAt || null
        continue
      }
      console.warn('[mops-announcements] FinMind fallback failed:', code, error?.message)
    }
  }
  return announcements
}

async function fetchMopsAnnouncementsHtml(date = '') {
  const year = isoToRocYear(Number(date.slice(0, 4)))
  if (year == null) {
    throw createMopsFetchError(`Invalid MOPS announcement date: ${date}`, {
      status: 400,
      endpoint: MOPS_ANNOUNCEMENTS_ENDPOINT,
      method: MOPS_FETCH_METHOD,
      durationMs: 0,
      timeoutMs: MOPS_FETCH_TIMEOUT_MS,
    })
  }
  const month = date.slice(4, 6)
  const day = date.slice(6, 8)

  const startedAt = Date.now()

  try {
    return await retryWithBackoff(
      async () => {
        await sleep(1000 + Math.floor(Math.random() * 1000))

        const attemptStartedAt = Date.now()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), MOPS_FETCH_TIMEOUT_MS)
        const userAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]

        try {
          const response = await fetch(MOPS_ANNOUNCEMENTS_ENDPOINT, {
            method: MOPS_FETCH_METHOD,
            signal: controller.signal,
            headers: {
              'User-Agent': userAgent,
              'Content-Type': 'application/x-www-form-urlencoded',
              Referer: 'https://mops.twse.com.tw/mops/web/t05st01',
            },
            body: new URLSearchParams({
              encodeURIComponent: 1,
              step: 1,
              firstin: 1,
              off: 1,
              queryName: 'co_id',
              inpuType: 'co_id',
              TYPEK: 'all',
              isnew: 'true',
              co_id: '',
              date1: `${year}/${month}/${day}`,
              date2: `${year}/${month}/${day}`,
              keyword3: '',
              keyword4: '',
              code1: '',
              TYPEK2: '',
              checkbtn: '',
            }).toString(),
          })
          const durationMs = Date.now() - attemptStartedAt

          if (!response.ok) {
            throw createMopsFetchError(`MOPS responded with ${response.status}`, {
              status: response.status,
              endpoint: MOPS_ANNOUNCEMENTS_ENDPOINT,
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
              endpoint: MOPS_ANNOUNCEMENTS_ENDPOINT,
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
              endpoint: MOPS_ANNOUNCEMENTS_ENDPOINT,
              method: MOPS_FETCH_METHOD,
              durationMs,
              timeoutMs: MOPS_FETCH_TIMEOUT_MS,
              cause: error,
            })
          }

          throw attachMopsFetchMetadata(error, {
            endpoint: error?.endpoint || MOPS_ANNOUNCEMENTS_ENDPOINT,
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

export async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const normalizedDate = normalizeAnnouncementDateInput(req.query?.date)
  if (!normalizedDate) {
    return res
      .status(400)
      .json({ error: '請提供日期參數，格式 YYYYMMDD / YYYY-MM-DD / YYYY/MM/DD' })
  }

  const codes = normalizeCodeList(req.query?.codes)
  const codesKey = codes.length > 0 ? codes.join(',') : 'all'
  const cacheKey = `mops-announcements-${normalizedDate}-${codesKey}`
  const cached = getCachedResponse(cacheKey)
  if (cached) {
    return res.status(200).json(withMopsAnnouncementsProvenance(cached, { cached: true }))
  }

  let announcements = []
  let upstreamError = ''
  let fallbackReason = null
  let source = 'mops'
  let degraded = false

  try {
    const html = await fetchMopsAnnouncementsHtml(normalizedDate)
    announcements = parseMopsAnnouncementHtml(html, { allowedCodes: codes }).map((item) => ({
      ...item,
      source: 'mops',
    }))
  } catch (error) {
    upstreamError = error?.message || 'MOPS announcement fetch failed'
    fallbackReason = MOPS_FAILED_FALLBACK_REASON
    degraded = true
    await recordSilentDrop(
      {
        context: 'mops-announcements.fetchMopsAnnouncementsHtml',
        source: 'mops',
        reason: classifyMopsFetchFailure(error),
        status: toFiniteStatus(error),
        endpoint: error?.endpoint || MOPS_ANNOUNCEMENTS_ENDPOINT,
        method: error?.method || MOPS_FETCH_METHOD,
        attempts: error?.attempts,
        durationMs: error?.durationMs,
        timeoutMs: error?.timeoutMs || MOPS_FETCH_TIMEOUT_MS,
        code: codes.join(',') || null,
        dataset: 'mops-announcements',
        error,
      },
      { quiet: true }
    )
  }

  const missingCodes =
    codes.length > 0
      ? codes.filter((code) => !announcements.some((item) => item.code === code))
      : []

  const maintenance = { hit: false, resumeAt: null }
  if (missingCodes.length > 0 || (announcements.length === 0 && codes.length > 0)) {
    const fallbackRows = await loadFinMindAnnouncementFallback(
      missingCodes.length > 0 ? missingCodes : codes,
      normalizedDate,
      maintenance
    )
    if (fallbackRows.length > 0) {
      const seen = new Set(announcements.map((item) => `${item.code}::${item.title}`))
      fallbackRows.forEach((item) => {
        const key = `${item.code}::${item.title}`
        if (seen.has(key)) return
        seen.add(key)
        announcements.push(item)
      })
      source = announcements.some((item) => item.source === 'mops') ? 'mixed' : 'finmind-fallback'
      degraded = degraded || source !== 'mops'
    }
  }

  if (announcements.length === 0) {
    source = 'fallback'
    degraded = true
    fallbackReason = fallbackReason || MOPS_EMPTY_FALLBACK_REASON
  }

  const result = withMopsAnnouncementsProvenance({
    date: normalizedDate,
    announcements,
    available: announcements.length > 0,
    source,
    degraded,
    ...(upstreamError ? { reason: upstreamError } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(maintenance.hit
      ? {
          finmindMaintenance: {
            reason: FINMIND_MAINTENANCE_REASON,
            label: FINMIND_MAINTENANCE_LABEL,
            resumeAt: maintenance.resumeAt,
          },
        }
      : {}),
    fetchedAt: new Date().toISOString(),
  })

  // PD-8 R2: a response shaped by FinMind maintenance is NOT cached — the first request at 07:00 refetches
  if (!maintenance.hit) setCachedResponse(cacheKey, result, 30 * 60)
  return res.status(200).json(result)
}

export default withApiAuth(handler)

export const mopsAnnouncementsSourceAdapter = createStockDataSource({
  name: 'mops:announcements',
  source: 'mops',
  canSatisfy(query) {
    return Boolean(normalizeAnnouncementDateInput(query?.date))
  },
  async fetch(query) {
    const fetchImpl = query?.fetchImpl || fetch
    const baseUrl = String(query?.baseUrl || '').replace(/\/$/, '')
    const searchParams = new URLSearchParams({
      date: String(query?.date || '').trim(),
    })
    if (query?.codes) searchParams.set('codes', String(query.codes))
    const response = await fetchImpl(`${baseUrl}/api/mops-announcements?${searchParams.toString()}`)
    if (!response.ok) throw new Error(`MOPS announcements adapter failed (${response.status})`)
    return withMopsAnnouncementsProvenance(await response.json())
  },
})
