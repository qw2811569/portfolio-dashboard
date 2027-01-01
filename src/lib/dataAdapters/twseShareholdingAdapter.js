// @ts-check
import {
  attachAdapterResultMetadata,
  attachSourceProvenance,
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from './sourceAdapter.js'
import { enumerateCalendarDaysIso, fetchJsonWithTimeout } from './twseOfficialUtils.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from '../../../api/_lib/snapshot-walkback.js'
import { isTradingDay } from '../market.js'
import { toNullableNumber } from '../numericUtils.js'
import { isoToRocYear, rocYmdToIso } from '../rocDate.js'

const TWSE_SHAREHOLDING_URL = 'https://www.twse.com.tw/fund/MI_QFIIS'
const TPEX_SHAREHOLDING_URL = 'https://www.tpex.org.tw/web/stock/3insti/qfii/qfii_result.php'
const TPEX_SHAREHOLDING_OPENAPI_URL = 'https://www.tpex.org.tw/openapi/v1/tpex_3insti_qfii'
const SINGLE_DAY_WALKBACK_MAX_BACK = 16
const AUTO_SINGLE_DAY_EMPTY_TRADING_DAY_CAP = 5
const RANGE_FAN_OUT_CONCURRENCY = 5
const OFFICIAL_READ_CONCURRENCY = 5
const SHAREHOLDING_LEVEL_FIELDS = Object.freeze([
  'foreignShares',
  'foreignRemainingShares',
  'foreignShareRatio',
  'foreignRemainRatio',
  'foreignUpperLimitRatio',
  'sharesIssued',
])

// Share at the official transport boundary, before taking a process-wide slot.
// No fulfilled/empty/error response is retained after its operation settles.
const pendingOfficialReads = new WeakMap()
const recorderIds = new WeakMap()
let nextRecorderId = 0
let activeOfficialReads = 0
const waitingOfficialReads = []

async function withOfficialReadSlot(task, signal) {
  await new Promise((resolve) => {
    const start = () => {
      activeOfficialReads += 1
      resolve()
    }
    if (activeOfficialReads < OFFICIAL_READ_CONCURRENCY) start()
    else waitingOfficialReads.push(start)
  })
  try {
    if (signal?.aborted) {
      const error = new Error('Official shareholding request aborted before admission')
      error.name = 'AbortError'
      throw error
    }
    return await task()
  } finally {
    activeOfficialReads -= 1
    waitingOfficialReads.shift()?.()
  }
}

function fetchShareholdingJson(url, options) {
  const fetchImpl = options.fetchImpl || fetch
  const task = () =>
    withOfficialReadSlot(() => fetchJsonWithTimeout(url, { ...options, fetchImpl }), options.signal)
  // Cancellation and custom retry policies belong to their caller. Do not
  // let one caller abort another, or borrow its retry clock/budget.
  if (options.signal || options.retryOptions || options.headers || options.method || options.body)
    return task()
  const recorder = options.silentDropRecorder
  if (recorder && !recorderIds.has(recorder)) recorderIds.set(recorder, ++nextRecorderId)
  const key = JSON.stringify([
    url,
    options.timeoutMs ?? null,
    options.retryProfile || 'singleShot',
    recorder ? recorderIds.get(recorder) : null,
  ])
  let pending = pendingOfficialReads.get(fetchImpl)
  if (!pending) {
    pending = new Map()
    pendingOfficialReads.set(fetchImpl, pending)
  }
  const existing = pending.get(key)
  if (existing) return existing
  const promise = task().finally(() => pending.delete(key))
  pending.set(key, promise)
  return promise
}

function sanitizeText(value = '') {
  return String(value ?? '')
    .replace(/\u3000/g, ' ')
    .trim()
}

/**
 * A non-ok official payload is a read failure, not proof that a stock has no
 * row. Keep that distinction explicit so it cannot advance the empty-day cap.
 *
 * @param {unknown} payload
 * @param {string} label
 */
function assertOfficialPayloadOk(payload, label) {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? /** @type {Record<string, unknown>} */ (payload)
      : null
  const status = sanitizeText(record?.stat)
  if (!status || status.toLowerCase() === 'ok') return

  const error = /** @type {Error & { code: string }} */ (
    new Error(`[${label}] official endpoint returned non-ok status: ${status}`)
  )
  error.code = 'OFFICIAL_NON_OK_STATUS'
  throw error
}

function resolvePayloadDate(value, queryDate, options) {
  const payloadDate = normalizeOfficialDate(value)
  // Range rows can enter the day-cache. Do not infer their date from the
  // query or silently count an unverifiable response as an empty success.
  if (isMultiDayRange(options) && payloadDate !== queryDate) {
    const error = new Error('Official shareholding range date echo is missing or mismatched')
    error.name = 'ShapeMismatchError'
    error.reason = 'shape-mismatch'
    throw error
  }
  // Preserve the pre-existing interactive/walkback payload compatibility.
  return payloadDate || queryDate
}

function normalizeStockCode(value = '') {
  return sanitizeText(value).toUpperCase()
}

function isCommonStockCode(code = '') {
  return /^\d{4}$/.test(normalizeStockCode(code))
}

function parseNullableLevel(value) {
  const normalized = sanitizeText(value).replace(/,/g, '').replace(/%/g, '')
  if (!normalized || normalized === '--' || normalized === '-') return null
  return toNullableNumber(normalized)
}

function parseNullableRatio(value) {
  const normalized = sanitizeText(value).replace(/,/g, '').replace(/%/g, '')
  if (!normalized || normalized === '--' || normalized === '-') return null
  return toNullableNumber(normalized)
}

function toIsoDate(year, month, day) {
  const yyyy = Number(year)
  const mm = Number(month)
  const dd = Number(day)
  if (!Number.isFinite(yyyy) || !Number.isFinite(mm) || !Number.isFinite(dd)) return null
  if (yyyy < 1900 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
}

function normalizeOfficialDate(value = '') {
  const raw = sanitizeText(value)
  if (!raw) return null

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (isoMatch) return toIsoDate(isoMatch[1], isoMatch[2], isoMatch[3])

  const rocTextMatch = raw.match(/民國\s*(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})/)
  if (rocTextMatch) {
    return rocYmdToIso(Number(rocTextMatch[1]), rocTextMatch[2], rocTextMatch[3])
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

  const slashMatch = raw.match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/)
  if (slashMatch) return rocYmdToIso(Number(slashMatch[1]), slashMatch[2], slashMatch[3])

  return null
}

function formatTaipeiToday() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function toTwseQueryDate(value = '') {
  const isoDate = normalizeOfficialDate(value)
  return isoDate ? isoDate.replace(/-/g, '') : ''
}

function toTpexQueryDate(value = '') {
  const isoDate = normalizeOfficialDate(value)
  if (!isoDate) return ''
  const year = isoToRocYear(Number(isoDate.slice(0, 4)))
  if (year == null) return ''
  return `${year}/${isoDate.slice(5, 7)}/${isoDate.slice(8, 10)}`
}

function resolveQueryDate({ startDate = '', endDate = '' } = {}) {
  const rawEnd = sanitizeText(endDate)
  const rawStart = sanitizeText(startDate)
  const resolved = normalizeOfficialDate(rawEnd) || normalizeOfficialDate(rawStart)
  if (resolved) return resolved
  return rawEnd || rawStart ? '' : formatTaipeiToday()
}

function isWithinRequestedRange(date, { startDate = '', endDate = '' } = {}) {
  const normalizedDate = normalizeOfficialDate(date)
  if (!normalizedDate) return false
  const normalizedStart = normalizeOfficialDate(startDate)
  const normalizedEnd = normalizeOfficialDate(endDate)
  if (normalizedStart && normalizedDate < normalizedStart) return false
  if (normalizedEnd && normalizedDate > normalizedEnd) return false
  return true
}

function isMultiDayRange(options = {}) {
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  return Boolean(startDate && endDate && startDate < endDate)
}

/**
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} task
 * @returns {Promise<Array<PromiseSettledResult<R>>>}
 */
async function mapLimitSettled(items, limit, task) {
  /** @type {Array<PromiseSettledResult<R>>} */
  const results = new Array(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, limit), items.length || 1)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++
      if (index >= items.length) return
      try {
        results[index] = { status: 'fulfilled', value: await task(items[index], index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

function dedupeShareholdingRowsByDate(rows = []) {
  const byDate = new Map()
  for (const row of rows) {
    const date = normalizeOfficialDate(row?.date)
    if (date) byDate.set(date, row)
  }
  return [...byDate.values()]
}

function collectShareholdingMissingFields(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) return []
  return SHAREHOLDING_LEVEL_FIELDS.filter((field) => rows.some((row) => row?.[field] == null))
}

function collectRangeOutcome(days, dayResults) {
  const rows = []
  const errors = []
  for (let index = 0; index < dayResults.length; index += 1) {
    const result = dayResults[index]
    if (result?.status === 'fulfilled') {
      if (result.value) rows.push(result.value)
      continue
    }
    errors.push({
      date: days[index],
      reason: normalizeFallbackReason(result?.reason) || 'official-failed',
    })
  }
  return { rows, errors }
}

async function resolveSingleDayShareholding(readCandidate, requestedDate, context) {
  // A future explicit date is not a freshness gap: there cannot be a "last
  // complete" snapshot for a trading day that has not happened yet. Probe that
  // date once so a scheduled official row can still resolve, but do not spend
  // the walk-back window relabeling older data as the future request.
  if (requestedDate > formatTaipeiToday()) {
    const snapshot = await readCandidate(requestedDate)
    if (!snapshot) return null
    return {
      row: {
        ...snapshot.row,
        date: requestedDate,
        requestedTradingDay: requestedDate,
        asOf: requestedDate,
        isFallback: false,
      },
      source: snapshot.source,
    }
  }

  const walkback = await readLatestAvailableSnapshot(readCandidate, requestedDate, {
    maxBack: SINGLE_DAY_WALKBACK_MAX_BACK,
  })

  switch (walkback.status) {
    case 'resolved':
    case 'walkback-resolved':
      return {
        row: {
          ...walkback.snapshot.row,
          date: walkback.resolvedDate,
          requestedTradingDay: requestedDate,
          asOf: walkback.resolvedDate,
          isFallback: walkback.isFallback,
        },
        source: walkback.snapshot.source,
      }
    case 'window-exhausted':
      return null
    case 'invalid-request': {
      const error = new Error(`[${context}] invalid requested date`)
      error.code = 'INVALID_SHAREHOLDING_DATE'
      throw error
    }
    case 'read-error':
    case 'invalid-snapshot':
      throw walkback.cause
    default:
      assertNeverSnapshotWalkbackStatus(walkback.status, context)
  }
}

/**
 * @param {import('./sourceAdapter.js').SourceName} source
 * @param {{ freshness?: import('./sourceAdapter.js').SourceFreshness, fallbackReason?: unknown }} [options]
 */
function buildShareholdingProvenance(source, options = {}) {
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
 *   freshness?: import('./sourceAdapter.js').SourceFreshness,
 *   fallbackReason?: unknown,
 *   isPartial?: boolean,
 *   missingFields?: string[],
 *   errors?: unknown[],
 * }} [options]
 * @returns {T[] & import('./sourceAdapter.js').AdapterResult<T>}
 */
function withShareholdingProvenance(rows, source, options = {}) {
  const provenance = buildShareholdingProvenance(source, options)
  attachSourceProvenance(rows, provenance)
  return attachAdapterResultMetadata(rows, {
    source: provenance.source,
    isPartial: options.isPartial,
    missingFields: options.missingFields || collectShareholdingMissingFields(rows),
    errors: options.errors,
  })
}

function normalizeTwseShareholdingRow(row = [], date = '') {
  const normalizedDate = normalizeOfficialDate(date)
  if (!normalizedDate || !Array.isArray(row)) return null

  return {
    date: normalizedDate,
    requestedTradingDay: normalizedDate,
    asOf: normalizedDate,
    isFallback: false,
    stockName: sanitizeText(row[1]) || null,
    foreignShares: parseNullableLevel(row[5]),
    foreignRemainingShares: parseNullableLevel(row[4]),
    foreignShareRatio: parseNullableRatio(row[7]),
    foreignRemainRatio: parseNullableRatio(row[6]),
    foreignUpperLimitRatio: parseNullableRatio(row[8]),
    sharesIssued: parseNullableLevel(row[3]),
    declaredAt: normalizeOfficialDate(row[11]),
    note: sanitizeText(row[10]) || null,
  }
}

function normalizeTpexShareholdingRow(row = [], date = '') {
  const normalizedDate = normalizeOfficialDate(date)
  if (!normalizedDate || !Array.isArray(row)) return null

  return {
    date: normalizedDate,
    requestedTradingDay: normalizedDate,
    asOf: normalizedDate,
    isFallback: false,
    stockName: sanitizeText(row[2]) || null,
    foreignShares: parseNullableLevel(row[5]),
    foreignRemainingShares: parseNullableLevel(row[4]),
    foreignShareRatio: parseNullableRatio(row[7]),
    foreignRemainRatio: parseNullableRatio(row[6]),
    foreignUpperLimitRatio: parseNullableRatio(row[8]),
    sharesIssued: parseNullableLevel(row[3]),
    declaredAt: null,
    note: sanitizeText(row[9]) || null,
  }
}

function normalizeTpexOpenApiShareholdingRow(row = {}) {
  const date = normalizeOfficialDate(row.Date)
  if (!date) return null

  return {
    date,
    requestedTradingDay: date,
    asOf: date,
    isFallback: false,
    stockName: sanitizeText(row.CompanyName) || null,
    foreignShares: parseNullableLevel(row['CurrentlySharesOC/FIHeld']),
    foreignRemainingShares: parseNullableLevel(row['AvailableSharesForOC/FIToInvest']),
    foreignShareRatio: parseNullableRatio(row['PercentageOfSharesOC/FMIHeld']),
    foreignRemainRatio: parseNullableRatio(row['PercentageOfAvailableInvestmentForOC/FI']),
    foreignUpperLimitRatio: parseNullableRatio(row.UpperLimitOfRegulatedInvestment),
    sharesIssued: parseNullableLevel(row.NumberOfSharesIssued),
    declaredAt: null,
    note: sanitizeText(row.Note) || null,
  }
}

async function fetchListedShareholdingSingleDay(stockCode, queryDate, options = {}) {
  const searchParams = new URLSearchParams({
    response: 'json',
    selectType: 'ALLBUT0999',
    date: toTwseQueryDate(queryDate),
  })
  const url = `${TWSE_SHAREHOLDING_URL}?${searchParams.toString()}`
  const payload = await fetchShareholdingJson(url, {
    ...options,
    label: 'TWSE shareholding',
    source: 'twse',
    dataset: 'twse-mi-qfiis',
    context: 'twseShareholdingAdapter.fetchListedShareholdingSingleDay',
  })
  assertOfficialPayloadOk(payload, 'TWSE shareholding')
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const payloadDate = resolvePayloadDate(payload?.date, queryDate, options)
  const row = rows.find((entry) => normalizeStockCode(entry?.[0]) === stockCode)
  return row ? normalizeTwseShareholdingRow(row, payloadDate) : null
}

async function fetchListedShareholding(stockCode, options = {}) {
  // Wave 6.4c (2026-05-18): mirror twseInstitutionalAdapter range-mode
  // fan-out. TWSE MI_QFIIS is single-day, so a multi-day request becomes
  // M HTTP calls (one per calendar day, ALL stocks per call, filtered
  // client-side). Same hard-error/empty distinction: 5xx/timeout → mark
  // degraded (twse-failed) so /api/finmind routes to FinMind instead of
  // returning a partially-filled "live" range.
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate).filter(
      (day) => !options.requestedDates || options.requestedDates.has(day)
    )
    const dayResults = await mapLimitSettled(days, RANGE_FAN_OUT_CONCURRENCY, (day) =>
      fetchListedShareholdingSingleDay(stockCode, day, options)
    )
    const { rows: accumulated, errors } = collectRangeOutcome(days, dayResults)
    // R1 P1.2 defense (PR #165 lesson): re-filter accumulated rows through
    // the requested range so any future contract drift can't poison the result.
    const filtered = dedupeShareholdingRowsByDate(
      accumulated.filter((row) =>
        isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
      )
    )
    return withShareholdingProvenance(filtered, 'twse', {
      freshness: errors.length > 0 ? 'fallback' : 'live',
      fallbackReason: errors.length > 0 ? 'twse-partial' : null,
      isPartial: errors.length > 0,
      errors,
    })
  }

  const queryDate = resolveQueryDate(options)
  const resolved = await resolveSingleDayShareholding(
    async (candidateDate) => {
      const row = await fetchListedShareholdingSingleDay(stockCode, candidateDate, options)
      return row?.date === candidateDate ? { row, source: 'twse' } : null
    },
    queryDate,
    'twse-shareholding'
  )
  return withShareholdingProvenance(resolved ? [resolved.row] : [], 'twse')
}

async function fetchOtcShareholdingFromWebSingleDay(stockCode, queryDate, options = {}) {
  const searchParams = new URLSearchParams({
    l: 'zh-tw',
    o: 'json',
    d: toTpexQueryDate(queryDate),
  })
  const url = `${TPEX_SHAREHOLDING_URL}?${searchParams.toString()}`
  const payload = await fetchShareholdingJson(url, {
    ...options,
    label: 'TPEx shareholding',
    source: 'tpex',
    dataset: 'tpex-qfii-result',
    context: 'twseShareholdingAdapter.fetchOtcShareholdingFromWebSingleDay',
  })
  assertOfficialPayloadOk(payload, 'TPEx shareholding')
  const table = Array.isArray(payload?.tables) ? payload.tables[0] : null
  const rows = Array.isArray(table?.data)
    ? table.data
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.aaData)
        ? payload.aaData
        : []
  const payloadDate = resolvePayloadDate(table?.date || payload?.date, queryDate, options)
  const row = rows.find(
    (entry) =>
      normalizeStockCode(entry?.[1]) === stockCode || normalizeStockCode(entry?.[0]) === stockCode
  )
  return row ? normalizeTpexShareholdingRow(row, payloadDate) : null
}

async function fetchOtcShareholdingFromWeb(stockCode, options = {}) {
  // Wave 6.4c (2026-05-18): mirror fetchListedShareholding's range loop.
  // TPEx qfii_result.php is single-day per call. Note this endpoint uses
  // its OWN date param name `d` and the ROC-year YYY/MM/DD format
  // (e.g. 115/05/13), NOT the YYYY/MM/DD format used by other TPEx
  // endpoints — handled by toTpexQueryDate().
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    const days = enumerateCalendarDaysIso(startDate, endDate).filter(
      (day) => !options.requestedDates || options.requestedDates.has(day)
    )
    const dayResults = await mapLimitSettled(days, RANGE_FAN_OUT_CONCURRENCY, (day) =>
      fetchOtcShareholdingFromWebSingleDay(stockCode, day, options)
    )
    const { rows: accumulated, errors } = collectRangeOutcome(days, dayResults)
    const filtered = dedupeShareholdingRowsByDate(
      accumulated.filter((row) =>
        isWithinRequestedRange(/** @type {string} */ (row.date), { startDate, endDate })
      )
    )
    return withShareholdingProvenance(filtered, 'tpex', {
      freshness: errors.length > 0 ? 'fallback' : 'live',
      fallbackReason: errors.length > 0 ? 'tpex-partial' : null,
      isPartial: errors.length > 0,
      errors,
    })
  }

  const queryDate = resolveQueryDate(options)
  const resolved = await resolveSingleDayShareholding(
    async (candidateDate) => {
      const row = await fetchOtcShareholdingFromWebSingleDay(stockCode, candidateDate, options)
      return row?.date === candidateDate ? { row, source: 'tpex' } : null
    },
    queryDate,
    'tpex-shareholding'
  )
  return withShareholdingProvenance(resolved ? [resolved.row] : [], 'tpex')
}

async function fetchOtcShareholdingFromOpenApi(stockCode, options = {}) {
  const payload = await fetchJsonWithTimeout(TPEX_SHAREHOLDING_OPENAPI_URL, {
    ...options,
    label: 'TPEx shareholding',
    source: 'tpex',
    dataset: 'tpex-3insti-qfii',
    context: 'twseShareholdingAdapter.fetchOtcShareholdingFromOpenApi',
  })
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : []
  const row = rows.find((entry) => normalizeStockCode(entry?.SecuritiesCompanyCode) === stockCode)
  const normalized = row ? normalizeTpexOpenApiShareholdingRow(row) : null
  const queryDate = resolveQueryDate(options)
  const resolved = await resolveSingleDayShareholding(
    async (candidateDate) =>
      normalized?.date === candidateDate ? { row: normalized, source: 'tpex' } : null,
    queryDate,
    'tpex-shareholding-openapi'
  )
  return withShareholdingProvenance(resolved ? [resolved.row] : [], 'tpex')
}

async function fetchOtcShareholding(stockCode, options = {}) {
  const webRows = await fetchOtcShareholdingFromWeb(stockCode, options)
  if (webRows.length > 0) return webRows

  // Wave 6.4c (2026-05-18): the OpenAPI fallback is single-day-only (no
  // date filter on its side). For range requests, falling through to it
  // would either return ~today's row (out of range) or nothing useful.
  // Preserve degraded provenance from the web range loop instead.
  const startDate = normalizeOfficialDate(options?.startDate || options?.start_date || '')
  const endDate = normalizeOfficialDate(options?.endDate || options?.end_date || '')
  if (startDate && endDate && startDate < endDate) {
    return webRows
  }

  return fetchOtcShareholdingFromOpenApi(stockCode, options)
}

async function fetchAutoShareholdingSingleDay(stockCode, options = {}) {
  const queryDate = resolveQueryDate(options)
  let emptyTradingDayCount = 0
  const resolved = await resolveSingleDayShareholding(
    async (candidateDate) => {
      // The shared walk-back enumerates calendar days. Do not spend upstream
      // calls on known weekends/holidays, and after five successfully-read
      // trading days are empty in both markets, let the remaining in-memory
      // candidates drain without more network work.
      if (
        !isTradingDay(candidateDate) ||
        emptyTradingDayCount >= AUTO_SINGLE_DAY_EMPTY_TRADING_DAY_CAP
      ) {
        return null
      }

      let listedError = null
      try {
        const listedRow = await fetchListedShareholdingSingleDay(stockCode, candidateDate, options)
        if (listedRow?.date === candidateDate) {
          return { row: listedRow, source: 'twse' }
        }
      } catch (error) {
        listedError = error
      }

      try {
        const otcRow = await fetchOtcShareholdingFromWebSingleDay(stockCode, candidateDate, options)
        if (otcRow?.date === candidateDate) {
          return { row: otcRow, source: 'tpex' }
        }
      } catch (error) {
        throw listedError || error
      }

      if (listedError) throw listedError
      emptyTradingDayCount += 1
      return null
    },
    queryDate,
    'auto-shareholding'
  )

  if (resolved) {
    return withShareholdingProvenance([resolved.row], resolved.source)
  }

  // Both date-addressable official datasets have already proved the bounded
  // window empty. The TPEx OpenAPI endpoint is the same batch without a date
  // selector, so another fallback request cannot recover an older candidate.
  return withShareholdingProvenance([], 'tpex')
}

/**
 * Fetch daily foreign shareholding from official TWSE/TPEx endpoints.
 *
 * @param {string} stockCode
 * @param {{
 *   startDate?: string,
 *   endDate?: string,
 *   market?: 'listed'|'otc'|'auto',
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   requestedDates?: Set<string>,
 * }} [options]
 * @returns {Promise<Array<{
 *   date: string,
 *   stockName: string | null,
 *   foreignShares: number | null,
 *   foreignRemainingShares: number | null,
 *   foreignShareRatio: number | null,
 *   foreignRemainRatio: number | null,
 *   foreignUpperLimitRatio: number | null,
 *   sharesIssued: number | null,
 *   declaredAt: string | null,
 *   note: string | null,
 * }>>}
 */
export async function fetchShareholdingFromOfficial(stockCode, options = {}) {
  const code = normalizeStockCode(stockCode)
  if (!isCommonStockCode(code))
    return withShareholdingProvenance([], 'fallback', {
      freshness: 'fallback',
      fallbackReason: 'parse-failed',
    })

  const market = ['listed', 'otc', 'auto'].includes(options?.market) ? options.market : 'auto'
  if (market === 'listed') return fetchListedShareholding(code, options)
  if (market === 'otc') return fetchOtcShareholding(code, options)
  if (!isMultiDayRange(options)) return fetchAutoShareholdingSingleDay(code, options)

  let listedError = null
  const listedRows = await fetchListedShareholding(code, options).catch((error) => {
    listedError = error
    return []
  })
  if (listedRows.length > 0) return listedRows

  // PR #167 R3 P1 (Codex 2026-05-19): range-mode adapters return degraded
  // empty arrays (not throw) on hard errors. Detect for merge.
  const listedDegraded =
    listedRows.length === 0 &&
    (listedRows.provenance?.source === 'fallback' ||
      listedRows.provenance?.freshness === 'fallback' ||
      listedRows.isPartial === true ||
      listedRows.errors?.length > 0)

  const otcRows = await fetchOtcShareholding(code, options).catch((error) => {
    if (listedError) throw listedError
    // A clean TWSE miss cannot establish that TPEx also had no rows.
    throw Object.assign(new Error('TPEx shareholding range failed', { cause: error }), {
      reason: 'tpex-failed',
    })
  })
  if (otcRows.length > 0) return otcRows
  if (listedError) throw listedError

  if (listedDegraded) {
    // With no positive row in either market, recovery must see every
    // failed date, not just the first market's closed-day failures.
    const otcErrors = Array.isArray(otcRows?.errors) ? otcRows.errors : []
    if (otcErrors.length === 0) return listedRows
    return withShareholdingProvenance([], 'twse', {
      freshness: 'fallback',
      fallbackReason: listedRows.provenance?.fallbackReason || 'twse-partial',
      isPartial: true,
      errors: [...(listedRows.errors || []), ...otcErrors],
    })
  }
  return otcRows
}

function getQueryCode(query) {
  return typeof query === 'string' ? query : query?.stockCode || query?.code
}

function canFetchOfficialShareholding(query) {
  return isCommonStockCode(getQueryCode(query))
}

export async function fetchShareholdingFromOfficialSourceResult(stockCode, options = {}) {
  try {
    const rows = await fetchShareholdingFromOfficial(stockCode, options)
    return createSourceResult(rows, rows.provenance || { source: 'fallback' })
  } catch (error) {
    const market = ['listed', 'otc'].includes(options?.market) ? options.market : 'auto'
    return createSourceResult(null, {
      source: market === 'listed' ? 'twse' : market === 'otc' ? 'tpex' : 'fallback',
      fetchedAt: new Date().toISOString(),
      freshness: 'fallback',
      preliminary: false,
      fallbackReason: normalizeFallbackReason(error) || 'http-5xx',
    })
  }
}

export const twseShareholdingSourceAdapter = createStockDataSource({
  name: 'twse:shareholding',
  source: 'twse',
  canSatisfy: canFetchOfficialShareholding,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchShareholdingFromOfficial(code, { ...options, market: 'listed' })
  },
})

export const tpexShareholdingSourceAdapter = createStockDataSource({
  name: 'tpex:shareholding',
  source: 'tpex',
  canSatisfy: canFetchOfficialShareholding,
  async fetch(query) {
    const code = getQueryCode(query)
    const options = query && typeof query === 'object' ? query : {}
    return fetchShareholdingFromOfficial(code, { ...options, market: 'otc' })
  },
})
