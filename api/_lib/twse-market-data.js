import {
  captureChipsRawObservation,
  attachChipsRawObservation,
} from '../../src/lib/chipsCoreObservation.js'
// Wave 2 (Codex Round 12 LGTM v4): process-wide official daily limiter
// for T86 / TPEx / FCNT / margin per-day fan-out. Co-located in api/_lib/
// so the file boundary stays inside the API layer (no client coupling).
import {
  acquireOfficialDailySlot,
  releaseOfficialDailySlot,
} from './twse-official-daily-limiter.js'
import { anySignal } from './abort-signals.js'
import {
  DEFAULT_RETRY_PROFILES,
  classifyFetchFailure,
  retryWithBackoff,
} from './retry-with-backoff.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from './snapshot-walkback.js'

// Phase 4B (UTC date trap sweep) — local Taipei-aware helper. Cannot
// import `src/lib/datetime.js` from API code per existing api/* boundary
// pattern (would couple client + server bundling). Each api/_lib file
// keeps its own copy; this one mirrors `api/_lib/finmind-day-cache.js:368`.
function formatTaipeiYmdCompact(when = new Date()) {
  const target = when instanceof Date && Number.isFinite(when.getTime()) ? when : new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}${values.month}${values.day}`
}

const TWSE_OPENAPI_BASE = 'https://openapi.twse.com.tw/v1'
const TWSE_SITE_BASE = 'https://www.twse.com.tw'
const TWSE_TIMEOUT_MS = 8000
const DEFAULT_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0; TWSE market data adapter)',
}

function createHttpError(url, response) {
  const error = new Error(`TWSE request failed (${response.status}) for ${url}`)
  error.status = response.status
  error.url = url
  error.headers = response?.headers || null
  error.response = response
  return error
}

function createTimeoutError(url, timeoutMs) {
  const error = new Error(`TWSE request timed out after ${timeoutMs}ms for ${url}`)
  error.name = 'TimeoutError'
  error.reason = 'timeout'
  error.timeoutMs = timeoutMs
  error.url = url
  return error
}

function createShapeMismatchError(url, message = 'TWSE response shape mismatch') {
  const error = new Error(`${message} for ${url}`)
  error.name = 'ShapeMismatchError'
  error.reason = 'shape-mismatch'
  // Closed machine code for consumers that classify by `error.code` (the chips
  // sector-flow builder's `classifyDateDropReason`): a shape mismatch is a known
  // upstream failure, not "the source had no rows".
  error.code = 'shape_mismatch'
  error.url = url
  return error
}

// The exact T86 closed-day payload (official probe 2026-06-13/14 and five other
// holidays): `stat` is exactly the apology string, `total` is the number 0 and
// there is NO `data` property. Exact on purpose — no trimming, no coercion, no
// "any non-OK stat": a padded or non-string stat, a string "0", or an exact stat
// with a `data` object is schema drift and must throw, not read as a clean
// absence. T86-only: MI_MARGN answers a closed day with a different string and
// no `total`, STOCK_DAY_ALL has no closed-day contract at all (#1109).
const T86_NO_DATA_STAT = '很抱歉，沒有符合條件的資料!'
function isT86NoDataPayload(payload) {
  return (
    !!payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    payload.stat === T86_NO_DATA_STAT &&
    payload.total === 0 &&
    !Object.hasOwn(payload, 'data')
  )
}

function parseJsonSafely(response) {
  return response.json().catch(() => null)
}

/**
 * Strict parsing, the default (#1109 catalog; #15 HPI): invalid JSON (`SyntaxError`) is a typed shape error; a
 * body read that fails in transport (AbortError, ECONNRESET, …) keeps its own error, so it stays a timeout / network failure
 * instead of turning into a permanent shape bug (`parseJsonSafely` folds all three into `null`).
 */
async function parseJsonStrict(response, url) {
  try {
    return await response.json()
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    const shapeError = createShapeMismatchError(url, 'TWSE response is not valid JSON')
    shapeError.cause = error
    throw shapeError
  }
}

function resolveRetryConfig({
  retryProfile = 'singleShot',
  retryOptions = {},
  spacingKey = 'twse',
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
    spacingKey: optionObject.spacingKey ?? spacingKey,
    minSpacingMs: optionObject.minSpacingMs ?? profile.minSpacingMs,
  }
}

function statusOrNull(error) {
  const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status)
  return Number.isFinite(status) ? status : null
}

async function recordTwseSilentDrop({
  error,
  context,
  dataset,
  url,
  method = 'GET',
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
        source: 'twse',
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
    // Logging must never change market-data fetch semantics.
  }
  error.silentDropLogged = true
}

/**
 * One attempt. Parsing is strict unless the caller passes `strictShape: false`; T86 is the only such caller
 * (its unreadable-body-is-shape policy is pinned by `t86-transport`, #1109). `signal` is the caller's
 * (optional): it is composed with this attempt's own timeout, and once the
 * CALLER has aborted its reason goes out as is (#15) — only this attempt's own timeout becomes the local
 * TimeoutError the retry profile retries.
 */
async function fetchTwseJsonPayload(
  url,
  { fetchImpl = fetch, timeoutMs = TWSE_TIMEOUT_MS, signal = null, strictShape = true } = {}
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(url, {
      headers: DEFAULT_HEADERS,
      signal: anySignal([signal, controller.signal]),
    })
    if (!response.ok) {
      throw createHttpError(url, response)
    }

    return strictShape ? await parseJsonStrict(response, url) : await parseJsonSafely(response)
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (error?.name === 'AbortError') {
      throw createTimeoutError(url, timeoutMs)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function sanitizeText(value) {
  return String(value ?? '')
    .replace(/\u3000/g, ' ')
    .trim()
}

function parseTwseNumber(value) {
  const raw = sanitizeText(value).replace(/,/g, '')
  if (!raw || raw === '--' || raw === '---') return null

  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeTwseDate(value) {
  const raw = sanitizeText(value)
  if (!raw) return null

  const compact = raw.replace(/[/-]/g, '')
  if (/^\d{8}$/.test(compact)) {
    const year = Number(compact.slice(0, 4))
    const month = compact.slice(4, 6)
    const day = compact.slice(6, 8)

    if (year > 1911) {
      return `${year}-${month}-${day}`
    }
  }

  if (/^\d{7}$/.test(compact)) {
    const rocYear = Number(compact.slice(0, 3))
    const month = compact.slice(3, 5)
    const day = compact.slice(5, 7)
    return `${rocYear + 1911}-${month}-${day}`
  }

  if (/^\d{6}$/.test(compact)) {
    const rocYear = Number(compact.slice(0, 2))
    const month = compact.slice(2, 4)
    const day = compact.slice(4, 6)
    return `${rocYear + 1911}-${month}-${day}`
  }

  return null
}

function normalizeRequestedDate(value) {
  const raw = sanitizeText(value)
  if (!raw) return null

  if (/^\d{8}$/.test(raw)) {
    return normalizeTwseDate(raw)
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw
  }

  return normalizeTwseDate(raw)
}

async function fetchTwseArray(
  url,
  {
    fetchImpl = fetch,
    timeoutMs = TWSE_TIMEOUT_MS,
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
    dataset = 'twse-openapi',
    context = 'twse-market-data.fetchTwseArray',
    signal = null,
    validatePayload = null,
  } = {}
) {
  const retryConfig = resolveRetryConfig({ retryProfile, retryOptions, spacingKey: 'twse' })
  const now = retryConfig.now || Date.now
  const startedAt = now()
  let attempts = 0
  let payload
  try {
    payload = await retryWithBackoff(
      async () => {
        attempts += 1
        return fetchTwseJsonPayload(url, { fetchImpl, timeoutMs, signal })
      },
      { ...retryConfig, signal }
    )
  } catch (error) {
    await recordTwseSilentDrop({
      error,
      context,
      dataset,
      url,
      attempts: error?.attempts || attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }

  // Endpoint validation runs on raw bytes' decoded shape before selecting a
  // wrapper or normalizing/filtering rows. Other endpoints retain their policy.
  if (!validatePayload || validatePayload(payload)) {
    if (Array.isArray(payload)) return payload
    if (Array.isArray(payload?.data)) return payload.data
  }

  const error = createShapeMismatchError(url)
  await recordTwseSilentDrop({
    error,
    context,
    dataset,
    url,
    attempts,
    startedAt,
    timeoutMs,
    silentDropRecorder,
    now,
  })
  // An invalid envelope/row is a contract failure, not "no rows" (#1109): every
  // array endpoint has a schema-valid empty form, so there is no swallow path.
  throw error
}

// t187ap03_L official probe: these six fields are strings. Additional keys
// are harmless, but missing/coerced fields cannot become a partial catalog.
const CATALOG_REQUIRED_FIELDS = [
  '公司代號',
  '公司名稱',
  '公司簡稱',
  '出表日期',
  '產業別',
  '上市日期',
]

function isCatalogPayload(payload) {
  return (
    Array.isArray(payload) &&
    payload.every((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      if (
        !CATALOG_REQUIRED_FIELDS.every(
          (key) => Object.hasOwn(row, key) && typeof row[key] === 'string'
        )
      )
        return false
      return /^[0-9A-Za-z]+$/.test(sanitizeText(row['公司代號'])) && !!sanitizeText(row['產業別'])
    })
  )
}

function normalizeCatalogRow(row) {
  return {
    code: sanitizeText(row['公司代號']),
    name: sanitizeText(row['公司名稱']),
    shortName: sanitizeText(row['公司簡稱']),
    date: normalizeTwseDate(row['出表日期']),
    industryCode: sanitizeText(row['產業別']) || null,
    listedAt: normalizeTwseDate(row['上市日期']),
  }
}

// STOCK_DAY_ALL has no query-date parameter. Validate the whole raw batch
// before date filtering, but leave unconsumed numeric strings to the normalizer.
const PRICE_REQUIRED_FIELDS = [
  'Date',
  'Code',
  'Name',
  'TradeVolume',
  'TradeValue',
  'OpeningPrice',
  'HighestPrice',
  'LowestPrice',
  'ClosingPrice',
  'Change',
  'Transaction',
]

function isDailyPriceDate(value) {
  const date = normalizeTwseDate(value)
  if (!date) return false
  const parsed = new Date(`${date}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function isClosingPriceValue(value) {
  const raw = value.trim()
  if (raw === '' || raw === '--' || raw === '---') return true
  return (
    /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) &&
    Number.isFinite(Number(raw.replace(/,/g, '')))
  )
}

function isDailyPricePayload(payload) {
  return (
    Array.isArray(payload) &&
    Array.from(payload).every((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      if (
        !PRICE_REQUIRED_FIELDS.every(
          (key) => Object.hasOwn(row, key) && typeof row[key] === 'string'
        )
      )
        return false
      return (
        /^[0-9A-Za-z]+$/.test(row.Code.trim()) &&
        isDailyPriceDate(row.Date) &&
        isClosingPriceValue(row.ClosingPrice)
      )
    })
  )
}

function normalizeDailyPriceRow(row) {
  const name = sanitizeText(row.Name)
  return {
    code: sanitizeText(row.Code),
    name,
    shortName: name,
    date: normalizeTwseDate(row.Date),
    tradeVolume: parseTwseNumber(row.TradeVolume),
    tradeValue: parseTwseNumber(row.TradeValue),
    openingPrice: parseTwseNumber(row.OpeningPrice),
    highestPrice: parseTwseNumber(row.HighestPrice),
    lowestPrice: parseTwseNumber(row.LowestPrice),
    closingPrice: parseTwseNumber(row.ClosingPrice),
    change: parseTwseNumber(row.Change),
    transactions: parseTwseNumber(row.Transaction),
  }
}

// BWIBBU_ALL is one undated HTTP batch; validate before date walkback.
// Name has a display fallback. Only identity, date and consumed metrics gate values.
const VALUATION_REQUIRED_FIELDS = ['Date', 'Code', 'Name', 'PEratio', 'DividendYield', 'PBratio']

function isValuationMetricValue(value) {
  const raw = value.trim()
  if (raw === '' || raw === '--' || raw === '---') return true
  return (
    /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) &&
    Number.isFinite(Number(raw.replace(/,/g, '')))
  )
}

function isValuationPayload(payload) {
  return (
    Array.isArray(payload) &&
    Array.from(payload).every((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      if (
        !VALUATION_REQUIRED_FIELDS.every(
          (key) => Object.hasOwn(row, key) && typeof row[key] === 'string'
        )
      )
        return false
      return (
        /^[0-9A-Za-z]+$/.test(row.Code.trim()) &&
        isDailyPriceDate(row.Date) &&
        isValuationMetricValue(row.PEratio) &&
        isValuationMetricValue(row.PBratio) &&
        isValuationMetricValue(row.DividendYield)
      )
    })
  )
}

function normalizeValuationRow(row) {
  const name = sanitizeText(row.Name)
  return {
    code: sanitizeText(row.Code),
    name,
    shortName: name,
    date: normalizeTwseDate(row.Date),
    peRatio: parseTwseNumber(row.PEratio),
    priceBookRatio: parseTwseNumber(row.PBratio),
    dividendYield: parseTwseNumber(row.DividendYield),
  }
}

// T86 positions are identified by official semantic labels before normalization.
// Only numbers consumed by the TWSE adapter / sector flow are value-checked.
const T86_FIELDS = [
  '證券代號',
  '證券名稱',
  '外陸資買進股數(不含外資自營商)',
  '外陸資賣出股數(不含外資自營商)',
  '外陸資買賣超股數(不含外資自營商)',
  '外資自營商買進股數',
  '外資自營商賣出股數',
  '外資自營商買賣超股數',
  '投信買進股數',
  '投信賣出股數',
  '投信買賣超股數',
  '自營商買賣超股數',
  '自營商買進股數(自行買賣)',
  '自營商賣出股數(自行買賣)',
  '自營商買賣超股數(自行買賣)',
  '自營商買進股數(避險)',
  '自營商賣出股數(避險)',
  '自營商買賣超股數(避險)',
  '三大法人買賣超股數',
]
const T86_CONSUMED_NUMBER_INDEXES = [2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]

function parseT86DeclaredTotal(payload) {
  if (!Object.hasOwn(payload, 'total') || payload.total == null) {
    return { present: false, valid: true, total: null }
  }
  if (typeof payload.total === 'number') {
    const valid = Number.isInteger(payload.total) && payload.total >= 0
    return { present: true, valid, total: valid ? payload.total : null }
  }
  if (typeof payload.total === 'string') {
    const trimmed = payload.total.trim()
    const valid = /^\d+$/.test(trimmed)
    return { present: true, valid, total: valid ? Number.parseInt(trimmed, 10) : null }
  }
  return { present: true, valid: false, total: null }
}

function isInstitutionalPayload(payload, queryDate) {
  const declaredTotal = parseT86DeclaredTotal(payload)
  return (
    payload.stat === 'OK' &&
    typeof payload.date === 'string' &&
    /^\d{8}$/.test(payload.date) &&
    isDailyPriceDate(payload.date) &&
    payload.date === queryDate &&
    Array.isArray(payload.fields) &&
    payload.fields.length === T86_FIELDS.length &&
    T86_FIELDS.every((field, index) => payload.fields[index] === field) &&
    (!declaredTotal.present ||
      (declaredTotal.valid && declaredTotal.total === payload.data.length)) &&
    Array.from(payload.data).every(
      (row) =>
        Array.isArray(row) &&
        row.length === T86_FIELDS.length &&
        Array.from(row).every((cell) => typeof cell === 'string') &&
        /^[0-9A-Za-z]+$/.test(row[0].trim()) &&
        T86_CONSUMED_NUMBER_INDEXES.every((index) => isValuationMetricValue(row[index]))
    )
  )
}

function sumInstitutionalNumbers(left, right) {
  return left == null || right == null ? null : left + right
}

function normalizeInstitutionalRow(row, normalizedDate) {
  const name = sanitizeText(row[1])
  const foreignBuy = parseTwseNumber(row[2])
  const foreignSell = parseTwseNumber(row[3])
  const foreignExDealerNet = parseTwseNumber(row[4])
  const foreignDealerBuy = parseTwseNumber(row[5])
  const foreignDealerSell = parseTwseNumber(row[6])
  const foreignDealerNet = parseTwseNumber(row[7])
  const foreignNet = sumInstitutionalNumbers(foreignExDealerNet, foreignDealerNet)
  const investmentTrustBuy = parseTwseNumber(row[8])
  const investmentTrustSell = parseTwseNumber(row[9])
  const investmentTrustNet = parseTwseNumber(row[10])
  const dealerSelfNet = parseTwseNumber(row[14])
  const dealerHedgeNet = parseTwseNumber(row[17])

  return {
    code: sanitizeText(row[0]),
    name,
    shortName: name,
    date: normalizedDate,
    foreignBuy,
    foreignSell,
    foreignNet,
    foreignDealerBuy,
    foreignDealerSell,
    foreignDealerNet,
    investmentTrustBuy,
    investmentTrustSell,
    investmentTrustNet,
    dealerNet: parseTwseNumber(row[11]),
    dealerBuy: sumInstitutionalNumbers(parseTwseNumber(row[12]), parseTwseNumber(row[15])),
    dealerSell: sumInstitutionalNumbers(parseTwseNumber(row[13]), parseTwseNumber(row[16])),
    dealerSelfBuy: parseTwseNumber(row[12]),
    dealerSelfSell: parseTwseNumber(row[13]),
    dealerSelfNet,
    dealerHedgeBuy: parseTwseNumber(row[15]),
    dealerHedgeSell: parseTwseNumber(row[16]),
    dealerHedgeNet,
    totalNet: parseTwseNumber(row[18]),
  }
}

function createInstitutionalUrl(date) {
  const compactDate = sanitizeText(date).replace(/-/g, '')
  return `${TWSE_SITE_BASE}/rwd/zh/fund/T86?date=${compactDate}&selectType=ALLBUT0999&response=json`
}

function createMarginUrl(date) {
  const compactDate = sanitizeText(date).replace(/-/g, '')
  return `${TWSE_SITE_BASE}/exchangeReport/MI_MARGN?response=json&date=${compactDate}&selectType=ALL`
}

function normalizeMarginRow(row, normalizedDate) {
  const name = sanitizeText(row[1])
  return {
    code: sanitizeText(row[0]),
    name,
    shortName: name,
    date: normalizedDate,
    marginBuy: parseTwseNumber(row[2]),
    marginSell: parseTwseNumber(row[3]),
    marginCashRepayment: parseTwseNumber(row[4]),
    marginPrevBalance: parseTwseNumber(row[5]),
    marginBalance: parseTwseNumber(row[6]),
    marginLimit: parseTwseNumber(row[7]),
    shortBuy: parseTwseNumber(row[8]),
    shortSell: parseTwseNumber(row[9]),
    shortStockRepayment: parseTwseNumber(row[10]),
    shortPrevBalance: parseTwseNumber(row[11]),
    shortBalance: parseTwseNumber(row[12]),
    shortLimit: parseTwseNumber(row[13]),
    offset: parseTwseNumber(row[14]),
    note: sanitizeText(row[15]) || null,
  }
}

/**
 * Catalog parsing and raw schema are always strict (#1109). A bare [] retains
 * the array contract; consumers requiring a usable catalog reject it locally.
 * Caller cancellation and body transport failures keep their original errors.
 */
export async function fetchListedStocksCatalog({
  timeoutMs = TWSE_TIMEOUT_MS,
  fetchImpl = fetch,
  retryProfile = 'singleShot',
  retryOptions,
  silentDropRecorder,
  signal = null,
} = {}) {
  const rows = await fetchTwseArray(`${TWSE_OPENAPI_BASE}/opendata/t187ap03_L`, {
    fetchImpl,
    timeoutMs,
    retryProfile,
    retryOptions,
    silentDropRecorder,
    dataset: 'twse-listed-stocks-catalog',
    signal,
    validatePayload: isCatalogPayload,
  })
  return rows.map(normalizeCatalogRow).filter((row) => row.code)
}

export async function fetchAllStockDailyPrices(
  date,
  {
    timeoutMs = TWSE_TIMEOUT_MS,
    fetchImpl = fetch,
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
  } = {}
) {
  const rows = await fetchTwseArray(
    `${TWSE_OPENAPI_BASE}/exchangeReport/STOCK_DAY_ALL?response=json`,
    {
      fetchImpl,
      timeoutMs,
      retryProfile,
      retryOptions,
      silentDropRecorder,
      dataset: 'twse-stock-day-all',
      validatePayload: isDailyPricePayload,
    }
  )
  const requestedDate = normalizeRequestedDate(date)

  return rows
    .map(normalizeDailyPriceRow)
    .filter((row) => row.code)
    .filter((row) => !requestedDate || row.date === requestedDate)
}

export async function fetchValuationMetrics(
  date,
  {
    timeoutMs = TWSE_TIMEOUT_MS,
    fetchImpl = fetch,
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
  } = {}
) {
  const rows = await fetchTwseArray(
    `${TWSE_OPENAPI_BASE}/exchangeReport/BWIBBU_ALL?response=json`,
    {
      fetchImpl,
      timeoutMs,
      retryProfile,
      retryOptions,
      silentDropRecorder,
      dataset: 'twse-bwibbu-all',
      validatePayload: isValuationPayload,
    }
  )
  const requestedDate = normalizeRequestedDate(date)
  const normalizedRows = rows.map(normalizeValuationRow).filter((row) => row.code)
  if (!requestedDate) {
    return normalizedRows.map((row) => ({
      ...row,
      asOf: row.date,
      isFallback: false,
    }))
  }

  const walkback = await readLatestAvailableSnapshot(
    async (candidateDate) => {
      const snapshotRows = normalizedRows.filter((row) => row.date === candidateDate)
      return snapshotRows.length > 0 ? snapshotRows : null
    },
    requestedDate,
    { maxBack: 16 }
  )

  switch (walkback.status) {
    case 'resolved':
    case 'walkback-resolved':
      return walkback.snapshot.map((row) => ({
        ...row,
        asOf: walkback.resolvedDate,
        isFallback: walkback.isFallback,
      }))
    case 'window-exhausted':
    case 'invalid-request':
      return []
    case 'read-error':
    case 'invalid-snapshot':
      throw walkback.cause
    default:
      assertNeverSnapshotWalkbackStatus(walkback.status, 'twse-valuation')
  }
}

// Preserve the verified no-data sentinel across the existing all-stock cache.
// A bare empty array does not carry enough information to attest publication.
function publicationAbsence() {
  return Object.defineProperty([], 'publicationState', { value: 'unpublished' })
}

export async function fetchInstitutionalInvestors(
  date,
  {
    timeoutMs = TWSE_TIMEOUT_MS,
    fetchImpl = fetch,
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
  } = {}
) {
  const requestedDate = normalizeRequestedDate(date)
  const queryDate = requestedDate ? requestedDate.replace(/-/g, '') : formatTaipeiYmdCompact()
  const url = createInstitutionalUrl(queryDate)
  const retryConfig = resolveRetryConfig({ retryProfile, retryOptions, spacingKey: 'twse' })
  const now = retryConfig.now || Date.now
  const startedAt = now()
  let attempts = 0
  let payload

  try {
    payload = await retryWithBackoff(async () => {
      attempts += 1
      return fetchTwseJsonPayload(url, { fetchImpl, timeoutMs, strictShape: false })
    }, retryConfig)
  } catch (error) {
    await recordTwseSilentDrop({
      error,
      context: 'twse-market-data.fetchInstitutionalInvestors',
      dataset: 'twse-t86',
      url,
      attempts: error?.attempts || attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }

  if (!Array.isArray(payload?.data)) {
    // A closed day is not a shape mismatch: TWSE answers a weekend/holiday with
    // HTTP 200, `stat: '很抱歉，沒有符合條件的資料!'`, `total: 0` and NO `data`
    // field (Codex R2 on #1110, official schema probe 2026-06-14). That exact
    // sentinel is the upstream saying "no rows", so it stays a clean `[]`;
    // anything else without an array `data` is a format failure.
    if (isT86NoDataPayload(payload)) return publicationAbsence()
    const error = createShapeMismatchError(url)
    await recordTwseSilentDrop({
      error,
      context: 'twse-market-data.fetchInstitutionalInvestors',
      dataset: 'twse-t86',
      url,
      attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    // #1054: a T86 payload that exists but has the wrong shape is a known
    // upstream failure. Returning `[]` here made every consumer read it as
    // "no rows for this date" (`missing_t86`), which no one can tell apart from
    // a genuinely empty day. Throw the typed error so the consumer records the
    // failure under its own name (`shape_mismatch`) instead of vouching for an
    // absence it cannot prove.
    throw error
  }

  if (!isInstitutionalPayload(payload, queryDate)) {
    const error = createShapeMismatchError(url)
    await recordTwseSilentDrop({
      error,
      context: 'twse-market-data.fetchInstitutionalInvestors',
      dataset: 'twse-t86',
      url,
      attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }

  const rows = payload.data
  const resolvedDate = normalizeRequestedDate(payload.date)
  const declaredTotal = parseT86DeclaredTotal(payload)

  const observation = captureChipsRawObservation('twse', resolvedDate, 'twse:institutional')
  const result = rows
    .map((row) =>
      attachChipsRawObservation(normalizeInstitutionalRow(row, resolvedDate), observation)
    )
    .filter((row) => row.code)
  if (declaredTotal.present && declaredTotal.valid && declaredTotal.total === rows.length) {
    Object.defineProperty(result, 't86TableComplete', { value: true })
  }
  return result
}

// -----------------------------------------------------------------------
// Wave 2 (Codex Round 12 LGTM v4): T86 all-stock daily singleflight +
// short-TTL memory cache + process-wide official daily limiter.
//
// **Problem.** TWSE T86 is a single-day endpoint that returns rows
// for ALL listed stocks on the queried date. The institutional adapter
// `fetchListedInstitutional` enumerates per-day range and calls this
// function once per day, then filters by stockCode. With 20 holdings
// each requesting a 20-day range during cold dossier enrichment,
// the legacy code path produced ~400 sequential T86 calls — most of
// them re-fetching the same daily all-stock payload that another
// in-flight holding was already pulling.
//
// **Singleflight.** `inFlightT86: Map<date, Promise<rows>>` dedupes
// concurrent in-flight T86 fetches by date. The first arrival fetches
// and resolves the promise; all subsequent callers awaiting the same
// date attach to the same promise reference, then each apply their
// own stockCode filter at the adapter layer.
//
// **Short-TTL memory cache (60s).** singleflight only dedupes the
// in-flight window; once the promise resolves, the entry is deleted
// from `inFlightT86`. The TTL cache holds the resolved all-stock rows
// for 60s so subsequent callers within that window can short-circuit
// without re-fetching. TTL deliberately short to limit staleness
// inside the institutional publish-uncertainty window.
//
// **Identity guard.** the `.finally(...)` that deletes from
// `inFlightT86` checks `=== p` so a stale promise's late delete does
// not erase a fresher promise's entry under unusual interleavings.
//
// **Clock injection (`_setT86ClockForTest`).** TTL hit/expire tests
// drive the clock via a test-only helper so they can deterministically
// step past the 60s boundary.
// -----------------------------------------------------------------------

const T86_ALL_STOCK_TTL_MS = 60_000

/** @type {Map<string, Promise<Array<Record<string, unknown>>>>} */
const inFlightT86 = new Map()
/** @type {Map<string, { rows: Array<Record<string, unknown>>, expiresAt: number }>} */
const t86Cache = new Map()

/** @returns {number} */
let t86ClockNow = () => Date.now()

/**
 * Concurrency-limited + singleflight + short-TTL wrapper around
 * {@link fetchInstitutionalInvestors}. Designed for the per-day
 * fan-out path; callers MUST filter by stockCode at the adapter
 * layer.
 *
 * @param {string} date
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch, priority?: 'active' | 'normal' }} [options]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function fetchInstitutionalInvestorsDeduped(date, options = {}) {
  const requestedDate = normalizeRequestedDate(date)
  const key = requestedDate ? requestedDate.replace(/-/g, '') : formatTaipeiYmdCompact()

  const cached = t86Cache.get(key)
  if (cached && cached.expiresAt > t86ClockNow()) {
    return cached.rows
  }

  const existing = inFlightT86.get(key)
  if (existing) return existing

  const { priority, ...fetchOpts } = options

  // Build the promise + register in the Map BEFORE the first `await`,
  // so concurrent callers in the same synchronous task scope attach to
  // the same promise. Pre-fix this used `await import()` which created
  // a microtask gap — a second caller could enter the function, see no
  // existing entry, and start a duplicate fetch.
  let promise
  promise = (async () => {
    await acquireOfficialDailySlot({ priority })
    try {
      const rows = await fetchInstitutionalInvestors(date, fetchOpts)
      t86Cache.set(key, { rows, expiresAt: t86ClockNow() + T86_ALL_STOCK_TTL_MS })
      return rows
    } finally {
      releaseOfficialDailySlot()
      if (inFlightT86.get(key) === promise) inFlightT86.delete(key)
    }
  })()
  inFlightT86.set(key, promise)
  return promise
}

/** Test-only reset of T86 singleflight + cache state. */
export function _resetT86CacheForTest() {
  inFlightT86.clear()
  t86Cache.clear()
}

/**
 * Test-only clock injection for TTL hit/expire tests. Pass `null`
 * to restore the default `Date.now` clock.
 *
 * @param {(() => number) | null} fn
 */
export function _setT86ClockForTest(fn) {
  t86ClockNow = fn || (() => Date.now())
}

export const _T86_ALL_STOCK_TTL_MS_FOR_TEST = T86_ALL_STOCK_TTL_MS

// MI_MARGN's captured no-data response has no exclamation mark or total.
// Unknown sentinel additions need endpoint evidence before being accepted.
function isMarginNoDataPayload(payload) {
  return (
    !!payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    payload.stat === '很抱歉，沒有符合條件的資料' &&
    Object.keys(payload).length === 1
  )
}

const MARGIN_DETAIL_FIELDS = [
  '代號',
  '名稱',
  '買進',
  '賣出',
  '現金償還',
  '前日餘額',
  '今日餘額',
  '次一營業日限額',
  '買進',
  '賣出',
  '現券償還',
  '前日餘額',
  '今日餘額',
  '次一營業日限額',
  '資券互抵',
  '註記',
]
const MARGIN_DETAIL_GROUPS = [
  ['股票', 2],
  ['融資', 6],
  ['融券', 6],
  ['', 1],
  ['', 1],
]

function isMarginBalanceValue(value) {
  const raw = value.trim()
  if (raw === '' || raw === '--' || raw === '---') return true
  return (
    /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw) && Number.isSafeInteger(Number(raw.replace(/,/g, '')))
  )
}

function getMarginDetailTable(payload, queryDate) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    payload.stat !== 'OK' ||
    typeof payload.date !== 'string' ||
    !/^\d{8}$/.test(payload.date) ||
    payload.date !== queryDate ||
    !Array.isArray(payload.tables)
  )
    return null
  const isoDate = `${payload.date.slice(0, 4)}-${payload.date.slice(4, 6)}-${payload.date.slice(6, 8)}`
  const parsedDate = new Date(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== isoDate)
    return null

  const candidates = payload.tables.filter(
    (table) =>
      Array.isArray(table?.fields) && table.fields[0] === '代號' && table.fields[1] === '名稱'
  )
  if (candidates.length !== 1) return null
  const table = candidates[0]
  if (
    table.fields.length !== MARGIN_DETAIL_FIELDS.length ||
    !MARGIN_DETAIL_FIELDS.every((field, index) => table.fields[index] === field) ||
    !Array.isArray(table.groups) ||
    table.groups.length !== MARGIN_DETAIL_GROUPS.length ||
    !MARGIN_DETAIL_GROUPS.every(
      ([title, span], index) =>
        table.groups[index]?.title === title && table.groups[index]?.span === span
    ) ||
    !Array.isArray(table.data)
  )
    return null
  // Only marginBalance has a business value consumer. Other columns retain
  // their raw string/position contract, including empty names and notes.
  if (
    !Array.from(table.data).every(
      (row) =>
        Array.isArray(row) &&
        row.length === MARGIN_DETAIL_FIELDS.length &&
        Array.from(row).every((value) => typeof value === 'string') &&
        /^[0-9A-Za-z]+$/.test(row[0].trim()) &&
        isMarginBalanceValue(row[6])
    )
  )
    return null
  return table
}

export async function fetchMarginTradingBalances(
  date,
  {
    timeoutMs = TWSE_TIMEOUT_MS,
    fetchImpl = fetch,
    retryProfile = 'singleShot',
    retryOptions,
    silentDropRecorder,
  } = {}
) {
  const requestedDate = normalizeRequestedDate(date)
  const queryDate = requestedDate ? requestedDate.replace(/-/g, '') : formatTaipeiYmdCompact()
  const url = createMarginUrl(queryDate)
  const retryConfig = resolveRetryConfig({ retryProfile, retryOptions, spacingKey: 'twse' })
  const now = retryConfig.now || Date.now
  const startedAt = now()
  let attempts = 0
  let payload

  try {
    payload = await retryWithBackoff(async () => {
      attempts += 1
      return fetchTwseJsonPayload(url, { fetchImpl, timeoutMs })
    }, retryConfig)
  } catch (error) {
    await recordTwseSilentDrop({
      error,
      context: 'twse-market-data.fetchMarginTradingBalances',
      dataset: 'twse-mi-margn',
      url,
      attempts: error?.attempts || attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }

  if (isMarginNoDataPayload(payload)) return publicationAbsence()
  const detailTable = getMarginDetailTable(payload, queryDate)
  if (!detailTable) {
    const error = createShapeMismatchError(url)
    await recordTwseSilentDrop({
      error,
      context: 'twse-market-data.fetchMarginTradingBalances',
      dataset: 'twse-mi-margn',
      url,
      attempts,
      startedAt,
      timeoutMs,
      silentDropRecorder,
      now,
    })
    throw error
  }

  const resolvedDate = normalizeRequestedDate(payload.date)
  const observation = captureChipsRawObservation('twse', resolvedDate, 'twse:margin')
  return detailTable.data.map((row) =>
    attachChipsRawObservation(normalizeMarginRow(row, resolvedDate), observation)
  )
}

// Wave 2 follow-up (2026-06-13): MI_MARGN all-stock daily singleflight +
// short-TTL cache + official daily limiter — SYMMETRIC to T86's
// `fetchInstitutionalInvestorsDeduped`. Root cause of the 2026-06-12 collect-chips
// HTTP 500 (Codex Round 34): the margin adapter called the RAW all-stock fetch
// once PER STOCK over the same trailing dates, so ~29 stocks × 8-10 dates each
// re-fetched the identical daily MI_MARGN payload → margin timeouts → 0 usable
// records → cron threw before snapshot write. Institutional already dedupes
// (`twseInstitutionalAdapter.js:315`); margin did not (`twseMarginAdapter.js:106`).
const MARGIN_ALL_STOCK_TTL_MS = 60_000
/** @type {Map<string, Promise<Array<Record<string, unknown>>>>} */
const inFlightMargin = new Map()
/** @type {Map<string, { rows: Array<Record<string, unknown>>, expiresAt: number }>} */
const marginCache = new Map()
/** @returns {number} */
let marginClockNow = () => Date.now()

/**
 * Concurrency-limited + singleflight + short-TTL wrapper around
 * {@link fetchMarginTradingBalances}. For the per-day fan-out path; callers MUST
 * filter by stockCode at the adapter layer (the rows are all-stock for the date).
 * Mirrors {@link fetchInstitutionalInvestorsDeduped}.
 *
 * @param {string} date
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch, priority?: 'active' | 'normal', retryProfile?: string, retryOptions?: any, silentDropRecorder?: any }} [options]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function fetchMarginTradingBalancesDeduped(date, options = {}) {
  const requestedDate = normalizeRequestedDate(date)
  const key = requestedDate ? requestedDate.replace(/-/g, '') : formatTaipeiYmdCompact()

  const cached = marginCache.get(key)
  if (cached && cached.expiresAt > marginClockNow()) {
    return cached.rows
  }

  const existing = inFlightMargin.get(key)
  if (existing) return existing

  const { priority, ...fetchOpts } = options

  // Register the promise BEFORE the first await so concurrent callers in the
  // same synchronous scope attach to it instead of starting a duplicate fetch.
  let promise
  promise = (async () => {
    await acquireOfficialDailySlot({ priority })
    try {
      const rows = await fetchMarginTradingBalances(date, fetchOpts)
      marginCache.set(key, { rows, expiresAt: marginClockNow() + MARGIN_ALL_STOCK_TTL_MS })
      return rows
    } finally {
      releaseOfficialDailySlot()
      if (inFlightMargin.get(key) === promise) inFlightMargin.delete(key)
    }
  })()
  inFlightMargin.set(key, promise)
  return promise
}

/** Test-only reset of margin singleflight + cache state. */
export function _resetMarginCacheForTest() {
  inFlightMargin.clear()
  marginCache.clear()
}

/**
 * Test-only clock injection for TTL hit/expire tests. Pass `null` to restore
 * the default `Date.now` clock.
 * @param {(() => number) | null} fn
 */
export function _setMarginClockForTest(fn) {
  marginClockNow = fn || (() => Date.now())
}

export const _MARGIN_ALL_STOCK_TTL_MS_FOR_TEST = MARGIN_ALL_STOCK_TTL_MS

/** Publication probes reuse the all-stock fetchers, strict schemas and limiter. */
export async function fetchListedChipsPublication(dataset, date) {
  const rows = await (dataset === 'institutional'
    ? fetchInstitutionalInvestorsDeduped(date, { retryOptions: { maxAttempts: 1 } })
    : fetchMarginTradingBalancesDeduped(date, { retryOptions: { maxAttempts: 1 } }))
  if (rows.publicationState === 'unpublished') return 'unpublished'
  return rows.length > 0 && rows.every((row) => row.date === date) ? 'published' : 'unknown'
}
