// @ts-check
import { chipsRawObservations } from '../chipsCoreObservation.js'
import {
  attachAdapterResultMetadata,
  attachSourceProvenance,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from './sourceAdapter.js'
import {
  DEFAULT_RETRY_PROFILES,
  classifyFetchFailure,
  retryWithBackoff,
} from '../../../api/_lib/retry-with-backoff.js'
import { parseFormattedNumber, toNullableNumber } from '../numericUtils.js'
import { rocYmdToIso } from '../rocDate.js'

export const DEFAULT_OFFICIAL_TIMEOUT_MS = 6000

const DEFAULT_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0; TWSE/TPEx official adapter)',
}

export function sanitizeText(value = '') {
  return String(value ?? '')
    .replace(/\u3000/g, ' ')
    .trim()
}

export function normalizeStockCode(value = '') {
  return sanitizeText(value).toUpperCase()
}

export function isCommonStockCode(code = '') {
  return /^\d{4}$/.test(normalizeStockCode(code))
}

/**
 * Parse an official TWSE/TPEx numeric cell as a nullable number.
 * Direct raw official file probes on 2026-11-10, 2026-12-23, 2026-12-30, and
 * 2026-12-31 (TWSE T86, TWSE MI_MARGN, TPEx insti/dailyTrade, TPEx
 * margin/balance; 16 files / ~308k numeric cells) showed 0 blank or `'--'`
 * numeric cells — untraded sides emit `'0'`, so blank/`'--'`/`'—'`/`'N/A'` or
 * non-numeric cells stay `null` instead of fabricating `0`.
 */
export function parseNumberValue(value) {
  return parseNullableNumber(value)
}

export function parseNullableNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = sanitizeText(value).replace(/%$/, '').trim()
  if (
    !normalized ||
    normalized === '--' ||
    normalized === '---' ||
    normalized === '-' ||
    normalized === '—' ||
    /^N\/?A$/i.test(normalized)
  ) {
    return null
  }
  return parseFormattedNumber(normalized)
}

function toIsoDate(year, month, day) {
  const yyyy = Number(year)
  const mm = Number(month)
  const dd = Number(day)
  if (!Number.isFinite(yyyy) || !Number.isFinite(mm) || !Number.isFinite(dd)) return null
  if (yyyy < 1900 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
}

export function normalizeOfficialDate(value = '') {
  const raw = sanitizeText(value)
  if (!raw) return null

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (isoMatch) return toIsoDate(isoMatch[1], isoMatch[2], isoMatch[3])

  const rocTextMatch = raw.match(/民國\s*(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})/)
  if (rocTextMatch) {
    return rocYmdToIso(Number(rocTextMatch[1]), rocTextMatch[2], rocTextMatch[3])
  }

  const slashMatch = raw.match(/^(\d{2,4})\/(\d{1,2})\/(\d{1,2})$/)
  if (slashMatch) {
    const year = Number(slashMatch[1])
    return year > 1911
      ? toIsoDate(year, slashMatch[2], slashMatch[3])
      : rocYmdToIso(year, slashMatch[2], slashMatch[3])
  }

  const compact = raw.replace(/[/-]/g, '')
  if (/^\d{8}$/.test(compact)) {
    const year = Number(compact.slice(0, 4))
    if (year > 1911) return toIsoDate(year, compact.slice(4, 6), compact.slice(6, 8))
    return rocYmdToIso(Number(compact.slice(0, 3)), compact.slice(3, 5), compact.slice(5, 7))
  }

  if (/^\d{7}$/.test(compact)) {
    return rocYmdToIso(Number(compact.slice(0, 3)), compact.slice(3, 5), compact.slice(5, 7))
  }

  if (/^\d{6}$/.test(compact)) {
    return rocYmdToIso(Number(compact.slice(0, 2)), compact.slice(2, 4), compact.slice(4, 6))
  }

  return null
}

export function formatTaipeiDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function formatTaipeiToday() {
  return formatTaipeiDate(new Date())
}

export function toQueryDate(value = '') {
  const date = normalizeOfficialDate(value)
  return date ? date.replace(/-/g, '') : ''
}

export function resolveQueryDate({ endDate = '', startDate = '', daysRequested = null } = {}) {
  const range = resolveQueryRange({ startDate, endDate, daysRequested })
  if (range.mode === 'single') return range.date
  const rawStart = sanitizeText(startDate)
  const rawEnd = sanitizeText(endDate)
  return range.endDate || range.startDate || (rawEnd || rawStart ? '' : formatTaipeiToday())
}

export function resolveDaysRequested(request = {}) {
  const days = Number(request?.days)
  const windowDays = Number(request?.window_days ?? request?.windowDays)
  if (Number.isFinite(days) && days > 0) return days
  if (Number.isFinite(windowDays) && windowDays > 0) return windowDays

  const startDate = String(request?.start_date ?? request?.startDate ?? '').trim()
  const endDate = String(request?.end_date ?? request?.endDate ?? '').trim()

  if (startDate && endDate && startDate === endDate) return 1
  if (!startDate && !endDate) return 1

  if (startDate && !endDate) return null
  if (!startDate && endDate) return null
  if (startDate && endDate && startDate !== endDate) return null

  return null
}

export function resolveQueryRange({ startDate = '', endDate = '', daysRequested = null } = {}) {
  const rawStart = sanitizeText(startDate)
  const rawEnd = sanitizeText(endDate)
  const normalizedStart = normalizeOfficialDate(rawStart)
  const normalizedEnd = normalizeOfficialDate(rawEnd)

  if (daysRequested === 1) {
    return {
      mode: 'single',
      date: normalizedEnd || normalizedStart || (rawEnd || rawStart ? '' : formatTaipeiToday()),
    }
  }

  return {
    mode: 'range',
    startDate: normalizedStart || '',
    endDate: normalizedEnd || '',
  }
}

export function isWithinRequestedRange(date, { startDate = '', endDate = '' } = {}) {
  const normalizedDate = normalizeOfficialDate(date)
  if (!normalizedDate) return false
  const normalizedStart = normalizeOfficialDate(startDate)
  const normalizedEnd = normalizeOfficialDate(endDate)
  if (normalizedStart && normalizedDate < normalizedStart) return false
  if (normalizedEnd && normalizedDate > normalizedEnd) return false
  return true
}

export function sortByDateDesc(rows = []) {
  return [...rows].sort((left, right) =>
    String(right?.date || '').localeCompare(String(left?.date || ''))
  )
}

export function buildOfficialProvenance(source, options = {}) {
  return normalizeSourceProvenance({
    source,
    fetchedAt: new Date().toISOString(),
    freshness: options.freshness || 'live',
    preliminary: false,
    fallbackReason: normalizeFallbackReason(options.fallbackReason),
  })
}

/**
 * @template T
 * @param {T[]} rows
 * @param {import('./sourceAdapter.js').SourceName} source
 * @param {{
 *   asOf?: unknown,
 *   freshness?: import('./sourceAdapter.js').SourceFreshness,
 *   fallbackReason?: unknown,
 *   isPartial?: boolean,
 *   missingFields?: unknown[],
 *   errors?: unknown[],
 *   rangeCoverage?: unknown,
 * }} [options]
 * @returns {T[] & import('./sourceAdapter.js').AdapterResult<T>}
 */
export function withOfficialProvenance(rows, source, options = {}) {
  const sourceRows = Array.isArray(rows) ? rows : []
  const normalizedRows = Object.isExtensible(sourceRows) ? sourceRows : [...sourceRows]
  const provenance = buildOfficialProvenance(source, options)
  attachSourceProvenance(normalizedRows, provenance)
  return attachAdapterResultMetadata(normalizedRows, {
    asOf: options.asOf,
    source: provenance.source,
    isPartial: options.isPartial,
    missingFields: options.missingFields,
    errors: options.errors,
    rangeCoverage: options.rangeCoverage,
    coreObservations: chipsRawObservations(normalizedRows),
  })
}

export function officialFallbackReason(source = 'official') {
  const normalized = sanitizeText(source).toLowerCase()
  if (normalized === 'twse') return 'twse-failed'
  if (normalized === 'tpex') return 'tpex-failed'
  return 'official-failed'
}

export function createHttpError(url, response, label = 'Official') {
  const error = new Error(`${label} request failed (${response.status}) for ${url}`)
  error.status = response.status
  error.url = url
  error.headers = response?.headers || null
  error.response = response
  return error
}

export function createTimeoutError(url, timeoutMs, label = 'Official') {
  const error = new Error(`${label} request timed out after ${timeoutMs}ms for ${url}`)
  error.name = 'TimeoutError'
  error.reason = 'timeout'
  error.timeoutMs = timeoutMs
  error.url = url
  return error
}

function createShapeMismatchError(
  url,
  label = 'Official',
  message = `${label} response shape mismatch`
) {
  const error = new Error(`${message} for ${url}`)
  error.name = 'ShapeMismatchError'
  error.reason = 'shape-mismatch'
  error.url = url
  return error
}

function inferOfficialSource(url = '') {
  const text = String(url || '').toLowerCase()
  if (text.includes('tpex.org.tw')) return 'tpex'
  if (text.includes('twse.com.tw')) return 'twse'
  return 'official'
}

function statusOrNull(error) {
  return toNullableNumber(error?.status ?? error?.statusCode ?? error?.response?.status)
}

function resolveRetryConfig({
  retryProfile = 'singleShot',
  retryOptions = {},
  spacingKey,
  source = 'official',
} = {}) {
  const optionProfile = typeof retryOptions === 'string' ? retryOptions : retryOptions?.retryProfile
  const profileName = optionProfile || retryProfile || 'singleShot'
  const profile = DEFAULT_RETRY_PROFILES[profileName] || DEFAULT_RETRY_PROFILES.singleShot
  const optionObject =
    retryOptions && typeof retryOptions === 'object' && !Array.isArray(retryOptions)
      ? retryOptions
      : {}
  return {
    ...profile,
    ...optionObject,
    spacingKey: optionObject.spacingKey ?? spacingKey ?? (source === 'official' ? null : source),
    minSpacingMs: optionObject.minSpacingMs ?? profile.minSpacingMs,
  }
}

async function recordOfficialSilentDrop({
  error,
  context,
  source,
  dataset,
  url,
  method,
  attempts,
  startedAt,
  timeoutMs,
  silentDropRecorder,
  now = Date.now,
}) {
  if (typeof silentDropRecorder !== 'function' || error?.silentDropLogged === true) return
  try {
    await silentDropRecorder(
      {
        context,
        source,
        reason: classifyFetchFailure(error),
        status: statusOrNull(error),
        endpoint: url,
        method,
        attempts,
        durationMs: Math.max(0, now() - startedAt),
        timeoutMs,
        dataset,
        error,
      },
      { quiet: true }
    )
  } catch {
    // Observability must not alter adapter fetch semantics.
  }
  error.silentDropLogged = true
}

/**
 * Inclusive YYYY-MM-DD enumeration in calendar days. Used by single-day
 * TWSE/TPEx adapters that need to fan out a range query day-by-day.
 *
 * Wave 6.4a (2026-05-18): hard cap aligns with `api/finmind.js`
 * `MAX_RANGE_FANOUT_DAYS` so the API gate and the adapter agree on the
 * boundary (margin/institutional/shareholding range queries past `maxDays`
 * are bypassed to FinMind at the gate; this cap is the safety belt if the
 * gate is misconfigured).
 *
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD (inclusive)
 * @param {{ maxDays?: number }} [opts]
 * @returns {string[]} list of YYYY-MM-DD between start and end inclusive, capped
 */
export function enumerateCalendarDaysIso(startDate, endDate, { maxDays = 92 } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return []
  /** @type {string[]} */
  const out = []
  const start = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return []
  for (let i = 0, cursor = end.getTime(); cursor >= start.getTime() && i < maxDays; i += 1) {
    out.push(new Date(cursor).toISOString().slice(0, 10))
    cursor -= 24 * 60 * 60 * 1000
  }
  return out.reverse()
}

/**
 * @param {string} url
 * @param {{ method?: string, body?: any, headers?: object, timeoutMs?: number, signal?: any, fetchImpl?: Function, label?: string, retryProfile?: string, retryOptions?: any, silentDropRecorder?: Function, source?: string, dataset?: any, context?: string }} [options]
 * @returns {Promise<any>}
 */
export async function fetchJsonWithTimeout(
  url,
  {
    method = 'GET',
    body,
    headers = {},
    timeoutMs = DEFAULT_OFFICIAL_TIMEOUT_MS,
    signal,
    fetchImpl = fetch,
    label = 'Official',
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
    source,
    dataset = null,
    context = 'twseOfficialUtils.fetchJsonWithTimeout',
  } = {}
) {
  const normalizedSource = source || inferOfficialSource(url)
  const retryConfig = resolveRetryConfig({
    retryProfile,
    retryOptions,
    source: normalizedSource,
  })
  const now = retryConfig.now || Date.now
  const startedAt = now()
  const normalizedMethod = String(method || 'GET').toUpperCase()
  let attempts = 0

  async function fetchOnce() {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    const abortFromCaller = () => controller.abort()
    if (signal?.aborted) {
      controller.abort()
    } else if (signal?.addEventListener) {
      signal.addEventListener('abort', abortFromCaller, { once: true })
    }

    try {
      // PR #165 R2/R3 (Codex 2026-05-18): omit `body` for GET/HEAD requests
      // (some fetch implementations and proxies warn or reject GET-with-body).
      // R3: normalize method to uppercase before the check so lowercase
      // callers (`get` / `head`) are handled correctly. POST/PUT/DELETE keep
      // their body unchanged.
      const fetchInit = {
        method: normalizedMethod,
        headers: {
          ...DEFAULT_HEADERS,
          ...headers,
        },
        signal: controller.signal,
      }
      if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
        fetchInit.body = body
      }
      const response = await fetchImpl(url, fetchInit)
      if (!response.ok) throw createHttpError(url, response, label)
      return await response.json().catch(() => null)
    } catch (error) {
      if (timedOut || error?.name === 'AbortError') {
        throw createTimeoutError(url, timeoutMs, label)
      }
      throw error
    } finally {
      clearTimeout(timer)
      if (signal?.removeEventListener) {
        signal.removeEventListener('abort', abortFromCaller)
      }
    }
  }

  try {
    return await retryWithBackoff(async () => {
      attempts += 1
      return fetchOnce()
    }, retryConfig)
  } catch (error) {
    await recordOfficialSilentDrop({
      error,
      context,
      source: normalizedSource,
      dataset,
      url,
      method: normalizedMethod,
      attempts: error?.attempts || attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }
}

/**
 * Normalize a date-like value to TPEx's expected `YYYY/MM/DD` format.
 * Accepts `YYYY-MM-DD`, `YYYYMMDD`, `YYYY/MM/DD`. Returns the input
 * unchanged when it doesn't match any known shape (helper is defensive,
 * not authoritative — callers should still pass canonical ISO).
 *
 * @param {string} value
 * @returns {string}
 */
function normalizeTpexDateParam(value) {
  const raw = String(value || '').trim()
  if (!raw) return raw
  // Already YYYY/MM/DD → pass through.
  if (/^\d{4}\/\d{2}\/\d{2}$/.test(raw)) return raw
  // YYYY-MM-DD → convert.
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoMatch) return `${isoMatch[1]}/${isoMatch[2]}/${isoMatch[3]}`
  // YYYYMMDD → convert.
  const compactMatch = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (compactMatch) return `${compactMatch[1]}/${compactMatch[2]}/${compactMatch[3]}`
  return raw
}

/**
 * Wave 6.4b (Codex 2026-05-18): historically named `postTpexJson` because
 * the original implementation used POST + form-encoded body. Live probing
 * during PR #165 review showed TPEx endpoints
 * (`insti/dailyTrade`, `margin/balance`, `afterTrading/peQryDate`) IGNORE
 * the `date` param entirely when called via POST and ALWAYS return the
 * latest trading day. The GET form with `date=YYYY/MM/DD` is the
 * contract that actually honors the requested date. Bug existed since
 * before Wave 6.4a (OTC margin/valuation single-day requests were
 * silently returning latest-day rows then filtered out as "out of range"
 * → count=0); Wave 6.4a's margin OTC range adapter exposed it as
 * duplicated-latest-day rows. This util fix repairs all 3 adapters at
 * once. Name kept for grep continuity but the method is now GET.
 *
 * @param {string} action TPEx endpoint path (e.g. 'insti/dailyTrade')
 * @param {Record<string, string|number|undefined>} params
 * @param {object} options
 * @returns {Promise<object>}
 */
export async function postTpexJson(action, params = {}, options = {}) {
  const normalizedParams = Object.fromEntries(
    Object.entries(params)
      .filter(([, value]) => value != null && String(value).trim() !== '')
      .map(([key, value]) => [key, key === 'date' ? normalizeTpexDateParam(value) : String(value)])
  )
  normalizedParams.response = 'json'
  const query = new URLSearchParams(normalizedParams).toString()
  const url = `https://www.tpex.org.tw/www/zh-tw/${action}?${query}`
  const retryConfig = resolveRetryConfig({
    retryProfile: options.retryProfile || 'singleShot',
    retryOptions: options.retryOptions,
    source: 'tpex',
  })
  const now = retryConfig.now || Date.now
  const startedAt = now()
  const payload = await fetchJsonWithTimeout(url, {
    ...options,
    method: 'GET',
    label: 'TPEx',
    source: 'tpex',
    dataset: options.dataset || `tpex-${String(action || '').replace(/[^a-z0-9]+/gi, '-')}`,
    context: options.context || 'twseOfficialUtils.postTpexJson',
  })

  const stat = sanitizeText(payload?.stat).toLowerCase()
  if (stat && stat !== 'ok') {
    const error = createShapeMismatchError(
      url,
      'TPEx',
      payload?.stat || `TPEx ${action} returned non-ok status`
    )
    await recordOfficialSilentDrop({
      error,
      context: options.context || 'twseOfficialUtils.postTpexJson',
      source: 'tpex',
      dataset: options.dataset || `tpex-${String(action || '').replace(/[^a-z0-9]+/gi, '-')}`,
      url,
      method: 'GET',
      attempts: 1,
      startedAt,
      timeoutMs: options.timeoutMs || DEFAULT_OFFICIAL_TIMEOUT_MS,
      silentDropRecorder: options.silentDropRecorder,
      now,
    })
    throw error
  }

  return payload
}

export async function fetchFinMindFallbackRows(stockCode, options = {}, reasonSource = 'official') {
  if (typeof options?.fallbackFetcher !== 'function') return null
  const fallbackRows = await options.fallbackFetcher(stockCode, options)
  return withOfficialProvenance(Array.isArray(fallbackRows) ? fallbackRows : [], 'finmind', {
    fallbackReason: officialFallbackReason(reasonSource),
  })
}
