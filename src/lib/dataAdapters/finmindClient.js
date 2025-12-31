import { FinMindApiError } from '../../../api/_lib/finmind-errors.js'
import { getFinMindDatasetConfig, resolveFinMindDatasetRequest } from './finmindDatasetRegistry.js'
import { toNullableNumber } from '../numericUtils.js'
import {
  SOURCE_FRESHNESS_STATES,
  SOURCE_PROVENANCE_SOURCES,
  attachSourceProvenance,
  isSourceProvenance,
  normalizeFallbackReason,
  normalizeSourceName,
  normalizeSourceProvenance,
} from './sourceAdapter.js'
import { fetchInstitutionalFromOfficialSourceResult } from './twseInstitutionalAdapter.js'
import { fetchMarginFromOfficialSourceResult, limitMarginDiagnostics } from './twseMarginAdapter.js'
import { fetchRiskFromOfficialSourceResult } from './twseRiskAdapter.js'
import {
  formatTaipeiDate,
  formatTaipeiToday,
  officialFallbackReason,
  resolveDaysRequested,
  resolveQueryRange,
} from './twseOfficialUtils.js'
import { fetchValuationFromOfficialSourceResult } from './twseValuationAdapter.js'
import { API_ENDPOINTS } from '../apiEndpoints.js'
import { classifyFetchFailure, retryWithBackoff } from '../../../api/_lib/retry-with-backoff.js'

const CACHE_PREFIX = 'fm-cache-'
export const FINMIND_CACHE_STALE_MS = 6 * 60 * 60 * 1000
const CACHE_TTL_MS = FINMIND_CACHE_STALE_MS
// Wave 4 (Codex Round 12 LGTM v4): bump concurrency 3 → 6. Pre-Wave 4
// the 3-slot cap was the dominant browser-side bottleneck — 20
// holdings × 3 scoped datasets = 60 requests queued behind 3 slots,
// so the active drawer code's institutional/valuation/revenue
// triple waited ~57s before firing in a live VM trace.
//
// **This semaphore IS the first real burst limiter for the route
// path.** Pre-Wave 4 review accurately noted that the server-side
// governor (`api/_lib/finmind-governor.js`) has a 1600-token bucket
// and per-dataset cooldown, but does NOT serialize a cold-process
// 6-wide burst — it only engages after a quota signal or bucket
// exhaustion. So lifting client cap from 3 to 6 raises the maximum
// immediate browser-originated route pressure. 6 is still small
// relative to FinMind's hourly quota (and to the route's own
// cache + official-first short-circuits), but bumps beyond 6
// should be made cautiously and paired with a stricter shared
// limiter, not relying on the governor alone.
const MAX_CONCURRENT_FINMIND = 6
const FINMIND_ROUTE_PATH = API_ENDPOINTS.FINMIND
const FINMIND_UPSTREAM_BASE = 'https://api.finmindtrade.com/api/v4/data'
const PROVENANCE_WARN_LIMIT = 10
const OFFICIAL_FIRST_TIMEOUT_MS = 6000
const SNAPSHOT_CACHE_DATE_DATASETS = new Set(['risk'])

const OFFICIAL_FIRST_FETCHERS = Object.freeze({
  institutional: fetchInstitutionalFromOfficialSourceResult,
  valuation: fetchValuationFromOfficialSourceResult,
  margin: fetchMarginFromOfficialSourceResult,
  risk: fetchRiskFromOfficialSourceResult,
})

const _provenanceWarnSeen = new Set()

function isAbortError(error = null) {
  const name = String(error?.name || '').toLowerCase()
  if (name === 'aborterror' || name === 'timeouterror') return true
  const reason = String(error?.reason || error?.code || '').toLowerCase()
  if (reason === 'aborterror') return true
  // safe-error-render: internal abort classification, never rendered to UI
  const message = String(error?.message || error || '').toLowerCase()
  return message.includes('abort')
}

function resolveAbortReason(error = null) {
  if (error == null) return null
  return error.reason || error.message || null
}

function assertNotAborted(signal = null) {
  if (!signal?.aborted) return
  const reason = resolveAbortReason(signal)
  throw reason || new DOMException('Operation aborted', 'AbortError')
}

function buildRequestSignal({ timeoutMs, signal }) {
  const timeoutSignal =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null
  if (!signal) return timeoutSignal || undefined
  if (!timeoutSignal) return signal
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal])
  }

  const mergedController = new AbortController()
  const forwardAbort = () => {
    mergedController.abort(
      resolveAbortReason(signal) || new DOMException('The operation was aborted.', 'AbortError')
    )
  }
  if (signal.aborted) {
    forwardAbort()
    return mergedController.signal
  }
  signal.addEventListener('abort', forwardAbort, { once: true })
  timeoutSignal.addEventListener(
    'abort',
    () => mergedController.abort(new DOMException('The operation timed out.', 'TimeoutError')),
    { once: true }
  )
  return mergedController.signal
}

function isRetryableFinMindFailure(error) {
  if (isAbortError(error)) return false
  const reason = classifyFetchFailure(error)
  return reason === 'throttle' || reason === '5xx' || reason === 'timeout'
}

let finmindInFlight = 0
/** @type {Array<() => void>} */
const finmindHighPriorityPending = []
/** @type {Array<() => void>} */
const finmindNormalPending = []

/**
 * Wave 4 (Codex Round 12 LGTM v4): priority-aware concurrency slot
 * with handoff pattern. The active drawer code's enrichment passes
 * `priority: 'active'` so its requests jump ahead of background
 * batch holdings already queued in `finmindNormalPending`.
 *
 * The concurrency cap is shared across both queues — high-priority
 * does NOT bypass `MAX_CONCURRENT_FINMIND`, it just gets first dibs
 * on the next available slot on release.
 *
 * Pre-Wave 4 the hook's `queue = [activeStockCode, ...rest]`
 * ordering only guaranteed the active code reached `enrichOne`
 * first in a fresh effect cycle. Once background `enrichOne` calls
 * had stuffed `finmindPending` (FIFO), the active code's later
 * fetches still queued behind them. The 57s start-time gap
 * measured in a live VM trace was exactly this case.
 *
 * @param {{ priority?: 'active' | 'normal' }} [options]
 */
function acquireFinMindSlot({ priority = 'normal' } = {}) {
  return new Promise((resolve) => {
    if (finmindInFlight < MAX_CONCURRENT_FINMIND) {
      finmindInFlight += 1
      resolve()
      return
    }
    if (priority === 'active') finmindHighPriorityPending.push(resolve)
    else finmindNormalPending.push(resolve)
  })
}

function releaseFinMindSlot() {
  // Drain high-priority pending first, then normal. Handoff
  // semantics: `next()` runs without decrementing `inFlight` —
  // the slot is transferred atomically (same race fix as the
  // server-side `acquireOfficialDailySlot`, see
  // `api/_lib/twse-official-daily-limiter.js`).
  const next = finmindHighPriorityPending.shift() || finmindNormalPending.shift()
  if (next) {
    next()
    return
  }
  finmindInFlight = Math.max(0, finmindInFlight - 1)
}

/** Test-only state probe for the priority slot. */
export function _getFinMindSlotStateForTest() {
  return {
    inFlight: finmindInFlight,
    maxInFlight: MAX_CONCURRENT_FINMIND,
    highPriorityDepth: finmindHighPriorityPending.length,
    normalDepth: finmindNormalPending.length,
  }
}

/** Test-only reset of FinMind slot state. */
export function _resetFinMindSlotForTest() {
  finmindInFlight = 0
  finmindHighPriorityPending.length = 0
  finmindNormalPending.length = 0
}

// Wave 4 (Codex Round 12 LGTM v4): active-fetch promise-map dedupe.
// Rapid `?stock=` URL changes (drawer toggle / quick re-renders)
// can fire multiple `enrichOne(activeStockCode)` concurrently.
// Without dedupe, every one acquires a slot and launches a
// duplicate upstream fetch — burning quota and racing the commit
// overlay. With the dedupe map, the second and later callers
// attach to the first's in-flight promise and resolve with the
// same state.
//
// Key includes everything that distinguishes request shape so a
// scoped fetch is NOT dedupe-merged with a different range or
// dataset (Codex Round 12 catch on the bare `datasetKey:code`
// idea). `priority` is intentionally NOT in the key — a `normal`
// caller can attach to an `active` in-flight, and vice versa; the
// response shape is identical regardless of priority.
//
// NOT a launch-time TTL stamp: the entry is keyed by the promise
// and cleaned in `.finally(...)` with an identity guard. Cancelled
// fetches release immediately, avoiding the R11 cancel-race that
// previously locked codes out for 30 min.
/** @type {Map<string, Promise<unknown>>} */
const activeInFlightFinMind = new Map()

export function _resetActiveInFlightFinMindForTest() {
  activeInFlightFinMind.clear()
}

export function _getActiveInFlightFinMindDepthForTest() {
  return activeInFlightFinMind.size
}

function shouldWarnInvalidProvenance(rawSource, rawFreshness) {
  if (_provenanceWarnSeen.size >= PROVENANCE_WARN_LIMIT) return false
  const key = `${typeof rawSource}:${typeof rawFreshness}:${SOURCE_PROVENANCE_SOURCES.includes(rawSource)}:${SOURCE_FRESHNESS_STATES.includes(rawFreshness)}`
  if (_provenanceWarnSeen.has(key)) return false
  _provenanceWarnSeen.add(key)
  return true
}

export function _resetProvenanceWarnSeen() {
  _provenanceWarnSeen.clear()
}

function getCacheKey(datasetKey, code, startDate = '', endDate = '', scope = 'route') {
  if (SNAPSHOT_CACHE_DATE_DATASETS.has(datasetKey)) {
    return `${CACHE_PREFIX}${scope}-${datasetKey}-${code}-${formatTaipeiDate(new Date())}`
  }

  return `${CACHE_PREFIX}${scope}-${datasetKey}-${code}-${startDate || 'na'}-${endDate || 'na'}`
}

function getCacheCodeFromKey(cacheKey = '') {
  const text = String(cacheKey || '')
  if (!text.startsWith(CACHE_PREFIX)) return ''
  const parts = text.slice(CACHE_PREFIX.length).split('-')
  if (parts[0] === 'route' || parts[0] === 'upstream') {
    return String(parts[2] || '').trim()
  }
  return String(parts[1] || '').trim()
}

function hasSuccessfulOfficialProvenance(provenance = null) {
  if (!isSourceProvenance(provenance)) return false
  return provenance.freshness !== 'fallback' && !provenance.fallbackReason
}

function isSuccessfulOfficialResult(result = null) {
  if (!result || result.success === false) return false
  if (result.success === true && !result.provenance) return true
  return hasSuccessfulOfficialProvenance(result.provenance)
}

function evictEmptyFinMindCache() {
  try {
    if (typeof localStorage === 'undefined') return
    const victims = []
    const len = localStorage.length || 0
    for (let index = 0; index < len; index += 1) {
      const key = localStorage.key(index)
      if (!key || !key.startsWith(CACHE_PREFIX)) continue
      try {
        const raw = localStorage.getItem(key)
        if (!raw) continue
        const parsed = JSON.parse(raw)
        if (
          Array.isArray(parsed?.data) &&
          parsed.data.length === 0 &&
          !hasSuccessfulOfficialProvenance(parsed?.provenance)
        ) {
          victims.push(key)
        }
      } catch {
        victims.push(key)
      }
    }
    for (const key of victims) {
      try {
        localStorage.removeItem(key)
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

evictEmptyFinMindCache()

let emptySidecarsChecked = false
const invalidEmptySidecarKeys = new Set()

function checkEmptySidecarsOnce() {
  if (emptySidecarsChecked) return
  emptySidecarsChecked = true
  try {
    if (typeof localStorage === 'undefined') return
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (!key?.startsWith(CACHE_PREFIX)) continue
      try {
        const parsed = JSON.parse(localStorage.getItem(key))
        if (
          !parsed?.emptyOutcome ||
          hasSuccessfulOfficialProvenance(parsed.emptyOutcome.state?.provenance)
        )
          continue
        // Logical eviction survives a failed storage rewrite; positive last-good
        // rows and their clock remain available for quota recovery.
        invalidEmptySidecarKeys.add(key)
        delete parsed.emptyOutcome
        try {
          localStorage.setItem(key, JSON.stringify(parsed))
        } catch {
          /* ignore */
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

// Explicit wire projection: retain attribution, never spread a provider payload
// over the client state (which also owns the last-good rows and error status).
export function projectFinMindRangeMetadata(payload = {}) {
  return {
    ...(payload?.rangeCoverage && Array.isArray(payload.errors)
      ? { errors: payload.errors, rangeCoverage: payload.rangeCoverage }
      : {}),
    ...limitMarginDiagnostics(payload?.officialDiagnostics, payload?.officialDiagnosticsTruncated),
  }
}

function readCacheEntry(cacheKey, { allowStale = false, removeExpired = true } = {}) {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(cacheKey)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const { data, ts } = parsed || {}
    const timestamp = Number(ts)
    if (!Number.isFinite(timestamp)) {
      if (removeExpired) localStorage.removeItem(cacheKey)
      return null
    }
    const ageMs = Math.max(0, Date.now() - timestamp)
    const isExpired = ageMs > CACHE_TTL_MS
    if (isExpired && !allowStale) {
      if (removeExpired) localStorage.removeItem(cacheKey)
      return null
    }
    return {
      data,
      ...projectFinMindRangeMetadata(parsed),
      emptyOutcome: invalidEmptySidecarKeys.has(cacheKey) ? null : (parsed?.emptyOutcome ?? null),
      ts: timestamp,
      ageMs,
      isExpired,
      provenance:
        parsed?.provenance && isSourceProvenance(parsed.provenance) ? parsed.provenance : null,
    }
  } catch {
    return null
  }
}

/**
 * Returns the age of the freshest dossier cache entry for a stock code without fetching.
 * @param {string} code
 * @returns {{ ageMs: number, newestAgeMs: number, oldestAgeMs: number, entryCount: number } | null}
 */
export function peekCachedDossierAge(code) {
  try {
    if (typeof localStorage === 'undefined') return null
    const targetCode = String(code || '').trim()
    if (!targetCode) return null

    const ages = []
    const len = localStorage.length || 0
    for (let index = 0; index < len; index += 1) {
      const key = localStorage.key(index)
      if (!key || !key.startsWith(CACHE_PREFIX)) continue
      if (getCacheCodeFromKey(key) !== targetCode) continue

      const cached = readCacheEntry(key, { allowStale: true, removeExpired: false })
      if (!cached) continue
      ages.push(cached.ageMs)
    }

    if (ages.length === 0) return null
    const newestAgeMs = Math.min(...ages)
    const oldestAgeMs = Math.max(...ages)
    return {
      ageMs: newestAgeMs,
      newestAgeMs,
      oldestAgeMs,
      entryCount: ages.length,
    }
  } catch {
    return null
  }
}

// An observed empty reply has its own clock; it must not replace or renew
// positive last-good rows. Store only the normalized public state projection.
function emptyOutcomeSnapshot(state) {
  if (!Array.isArray(state?.data) || state.data.length || state.degraded || state.error) return null
  return {
    data: [],
    ...projectFinMindRangeMetadata(state),
    ...(state.absence ? { absence: state.absence } : {}),
    fetchedAt: state.fetchedAt,
    source: state.source,
    provenance: state.provenance,
  }
}

function readFreshEmptyOutcome(cached) {
  const outcome = cached?.emptyOutcome
  const ts = toNullableNumber(outcome?.ts)
  if (ts === null || ts > Date.now() || Date.now() - ts > CACHE_TTL_MS) return null
  const state = emptyOutcomeSnapshot(outcome?.state)
  if (!state || !isSourceProvenance(state.provenance)) return null
  return {
    ...buildCachedFinMindState(state),
    fetchedAt: state.fetchedAt,
    ...(state.absence ? { absence: state.absence } : {}),
  }
}

function rememberEmptyOutcome(cacheKey, state) {
  const snapshot = emptyOutcomeSnapshot(state)
  if (!snapshot) return
  try {
    if (typeof localStorage === 'undefined') return
    const stored = JSON.parse(localStorage.getItem(cacheKey))
    if (!Array.isArray(stored?.data) || !stored.data.length) return
    localStorage.setItem(
      cacheKey,
      JSON.stringify({ ...stored, emptyOutcome: { ts: Date.now(), state: snapshot } })
    )
    invalidEmptySidecarKeys.delete(cacheKey)
  } catch {
    /* ignore */
  }
}

function writeCache(cacheKey, data, provenance = null, metadata = {}) {
  try {
    if (typeof localStorage === 'undefined') return
    const now = Date.now()
    const empty = emptyOutcomeSnapshot(metadata)
    localStorage.setItem(
      cacheKey,
      JSON.stringify({
        data,
        ...projectFinMindRangeMetadata(metadata),
        ts: now,
        ...(empty ? { emptyOutcome: { ts: now, state: empty } } : {}),
        provenance: provenance ? normalizeSourceProvenance(provenance) : null,
      })
    )
    invalidEmptySidecarKeys.delete(cacheKey)
  } catch {
    /* ignore */
  }
}

function buildRouteUrl({ datasetKey, code, startDate, endDate, cacheOk = false, market = 'auto' }) {
  const searchParams = new URLSearchParams({
    dataset: datasetKey,
    code: String(code || '').trim(),
  })
  if (startDate) searchParams.set('start_date', startDate)
  if (endDate) searchParams.set('end_date', endDate)
  if (cacheOk) searchParams.set('cache_ok', '1')
  const normalizedMarket = normalizeMarketContext(market)
  if (normalizedMarket !== 'auto') searchParams.set('market', normalizedMarket)
  return `${FINMIND_ROUTE_PATH}?${searchParams.toString()}`
}

function buildUpstreamUrl({ finmindDataset, code, startDate, endDate }) {
  const searchParams = new URLSearchParams({
    dataset: finmindDataset,
    data_id: String(code || '').trim(),
  })
  if (startDate) searchParams.set('start_date', startDate)
  if (endDate) searchParams.set('end_date', endDate)

  const token = String(process.env.FINMIND_TOKEN || '').trim()
  if (token) searchParams.set('token', token)

  return `${FINMIND_UPSTREAM_BASE}?${searchParams.toString()}`
}

function mergeRequestWithBoundaryOptions(request = {}, options = {}) {
  const merged = {
    ...(request && typeof request === 'object' ? request : {}),
  }

  for (const key of ['startDate', 'endDate', 'days', 'months', 'windowDays', 'windowMonths']) {
    if (merged[key] == null && options?.[key] != null) {
      merged[key] = options[key]
    }
  }

  return merged
}

function getOfficialFirstFetcher(datasetKey) {
  return OFFICIAL_FIRST_FETCHERS[String(datasetKey || '').trim()] || null
}

function shouldFetchOfficialFirst(datasetKey, scope, options = {}) {
  return (
    scope === 'route' && options?.officialFirst !== false && getOfficialFirstFetcher(datasetKey)
  )
}

function isOfficialOnlyDataset(config = null) {
  return config?.officialOnly === true || !config?.finmindDataset
}

function normalizeMarketContext(value = 'auto') {
  const market = String(value || '')
    .trim()
    .toLowerCase()
  return ['listed', 'otc', 'auto'].includes(market) ? market : 'auto'
}

function resolveClientDaysRequested(request = {}) {
  const months = Number(request?.months ?? request?.windowMonths)
  if (Number.isFinite(months) && months > 0) return null
  return resolveDaysRequested(request)
}

function resolveOfficialFirstQueryRange({ startDate = '', endDate = '', request = {} } = {}) {
  const daysRequested = resolveClientDaysRequested(request)
  const windowDays = Number(daysRequested)
  const rangeEndDate =
    !endDate && Number.isFinite(windowDays) && windowDays > 1 ? formatTaipeiToday() : endDate
  return {
    ...resolveQueryRange({ startDate, endDate: rangeEndDate, daysRequested }),
    daysRequested,
    endDate: rangeEndDate || endDate || '',
  }
}

function officialFallbackReasonForProvenance(provenance = {}, market = 'auto') {
  const source = String(provenance?.source || '')
    .trim()
    .toLowerCase()
  const freshness = String(provenance?.freshness || '')
    .trim()
    .toLowerCase()
  const existingFallback = provenance?.fallbackReason ? String(provenance.fallbackReason) : ''
  // PR #167 (Qwen R1 L3 finding 2026-05-19): same narrowed logic as
  // `api/finmind.js:officialFallbackReasonForProvenance`. Empty-but-successful
  // official responses (`source: 'twse'|'tpex'`, `freshness: 'live'`, no
  // fallbackReason) should NOT be attributed `twse-failed` / `tpex-failed`.
  // Kept duplicated with the server-side copy until L3 unification.
  if (source === 'twse' || source === 'tpex') {
    if (freshness === 'fallback' || existingFallback) {
      return officialFallbackReason(source)
    }
    return null
  }
  if (source === 'fallback') {
    // PR #167 R3 P1 + R4 L2 (Codex 2026-05-19): preserve any source-
    // qualified fallback code (`twse-*` or `tpex-*`). Generic codes don't
    // tell us which side failed → market default.
    if (/^(twse|tpex)-/.test(existingFallback)) {
      return existingFallback
    }
    return normalizeMarketContext(market) === 'otc' ? 'tpex-failed' : 'twse-failed'
  }
  return null
}

function buildOfficialState(data, provenance) {
  const normalizedProvenance = normalizeSourceProvenance(provenance)
  const rows = Array.isArray(data) ? data : []
  attachSourceProvenance(rows, normalizedProvenance)

  return {
    data: rows,
    isStale: false,
    error: null,
    degraded: false,
    fetchedAt: normalizedProvenance.fetchedAt,
    source: normalizedProvenance.source,
    provenance: normalizedProvenance,
    fallbackSnapshot: null,
  }
}

function addOfficialFallbackReason(state, reason) {
  if (!reason || state?.degraded) return state
  const source = normalizeSourceName(state?.provenance?.source || state?.source, 'finmind')
  if (source !== 'finmind') return state
  const provenance = normalizeSourceProvenance({
    ...(state?.provenance || {}),
    source,
    freshness: state?.provenance?.freshness || 'live',
    fallbackReason: reason,
  })
  attachSourceProvenance(state.data, provenance)
  return {
    ...state,
    source: provenance.source,
    fetchedAt: provenance.fetchedAt,
    provenance,
  }
}

function classifyFinMindErrorMessage(message = '') {
  const text = String(message || '').trim()
  if (!text) return 'analysis-unavailable'
  if (/unauthorized|forbidden|401|auth/i.test(text)) {
    return 'auth-required'
  }
  if (/quota|upper limit|rate limit|429|402|governor blocked/i.test(text)) {
    return 'quota-exceeded'
  }
  if (/timeout|timed out|503|504|502|upstream_error/i.test(text)) {
    return 'api-timeout'
  }
  return 'analysis-unavailable'
}

function isQuotaError(error = null) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const status = Number(error?.status || error?.response?.status || 0)
  if (status === 402 || status === 429) return true

  const text = [
    error?.message,
    error?.reason,
    error?.error,
    error?.warning,
    error?.degradedMeta?.reason,
    error?.provenance?.fallbackReason,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return /quota|upper limit|rate limit|rate_limited|governor blocked|402|429/.test(text)
}

function createFinMindHttpError(message, status, payload = null) {
  const error = new Error(String(message || `FinMind request failed (${status || 'unknown'})`))
  error.status = Number(status) || null
  error.payload = payload
  return error
}

function resolveFinMindProvenanceSource(source = 'finmind') {
  const normalized = String(source || '')
    .trim()
    .toLowerCase()
  if (normalized === 'cache' || normalized === 'finmind-cache') return 'finmind'
  if (normalized.includes('snapshot') || normalized.includes('degraded')) return 'fallback'
  return normalizeSourceName(normalized, 'finmind')
}

function resolveFinMindFreshness(payload = {}) {
  const source = String(payload?.source || '')
    .trim()
    .toLowerCase()
  if (payload?.degraded === true || source.includes('fallback') || source.includes('degraded')) {
    return 'fallback'
  }
  if (source === 'cache' || source.includes('cache')) return 'cached'
  return 'live'
}

export function buildFinMindProvenance(payload = {}, options = {}) {
  if (payload?.provenance) {
    if (isSourceProvenance(payload.provenance)) {
      return payload.provenance
    }
    const rawSource = payload.provenance?.source
    const rawFreshness = payload.provenance?.freshness
    if (typeof console !== 'undefined' && shouldWarnInvalidProvenance(rawSource, rawFreshness)) {
      console.warn('[buildFinMindProvenance] invalid payload.provenance shape', {
        sourceType: typeof rawSource,
        sourceLen: typeof rawSource === 'string' ? rawSource.length : undefined,
        sourceInEnum: SOURCE_PROVENANCE_SOURCES.includes(rawSource),
        freshnessType: typeof rawFreshness,
        freshnessInEnum: SOURCE_FRESHNESS_STATES.includes(rawFreshness),
      })
    }
    return normalizeSourceProvenance({
      source: 'fallback',
      freshness: 'fallback',
      fallbackReason: 'invalid-provenance-shape',
      preliminary: false,
      fetchedAt: payload.fetchedAt || new Date().toISOString(),
    })
  }

  const source =
    options && typeof options === 'object' && !Array.isArray(options)
      ? options.source || 'finmind'
      : 'finmind'
  const degradedMeta =
    payload?.degradedMeta && typeof payload.degradedMeta === 'object' ? payload.degradedMeta : {}
  const fallbackReason =
    degradedMeta.reason || payload?.reason || payload?.error || payload?.warning || null

  return normalizeSourceProvenance({
    source: resolveFinMindProvenanceSource(payload?.source || source),
    fetchedAt: String(payload?.fetchedAt || '').trim() || new Date().toISOString(),
    freshness: resolveFinMindFreshness(payload),
    preliminary: false,
    fallbackReason: normalizeFallbackReason(fallbackReason),
  })
}

function buildCachedFinMindState(
  cached,
  { fallback = false, cacheKey = '', error = null, current = null } = {}
) {
  const cachedProvenance =
    cached.provenance ?? buildFinMindProvenance({ source: 'cache' }, { source: 'finmind' })
  const fallbackAt = new Date().toISOString()
  const adjustedProvenance = fallback
    ? normalizeSourceProvenance({
        ...cachedProvenance,
        freshness: 'fallback',
        fallbackReason: 'quota-exceeded',
      })
    : normalizeSourceProvenance({
        ...cachedProvenance,
        freshness: 'cached',
      })
  const safeData = Array.isArray(cached.data) ? cached.data : []
  attachSourceProvenance(safeData, adjustedProvenance)

  if (!fallback) {
    return {
      data: safeData,
      ...projectFinMindRangeMetadata(cached),
      isStale: false,
      error: null,
      degraded: false,
      fetchedAt: adjustedProvenance.fetchedAt,
      source: adjustedProvenance.source,
      freshness: 'cached',
      provenance: adjustedProvenance,
      fallbackSnapshot: null,
    }
  }

  // Quota-exceeded provenance metadata for upstream gating + DevDatasetStatus;
  // not rendered as user copy. Adapter callers pattern-match on
  // `reason: 'quota-exceeded'` and apply localized user-facing copy via
  // formatters before any UI render.
  // safe-error-render: quota-exceeded provenance, formatters wrap before UI
  const message = String(error?.message || '').trim() || null
  return {
    data: safeData,
    // Cached attempt history stays timestamped; only the current response may
    // supply the top-level official attempt for a last-good reconstruction.
    ...projectFinMindRangeMetadata(current || error?.payload),
    ...limitMarginDiagnostics(
      [
        ...(cached.officialDiagnostics || []),
        ...(cached.rangeCoverage
          ? [
              {
                fetchedAt: cached.provenance?.fetchedAt,
                errors: cached.errors,
                rangeCoverage: cached.rangeCoverage,
              },
            ]
          : []),
        ...((current || error?.payload)?.officialDiagnostics || []),
      ],
      cached.officialDiagnosticsTruncated ||
        (current || error?.payload)?.officialDiagnosticsTruncated
    ),
    isStale: true,
    error: {
      reason: 'quota-exceeded',
      message,
    },
    degraded: true,
    fetchedAt: adjustedProvenance.fetchedAt,
    source: 'cache-quota-fallback',
    freshness: 'stale-fallback',
    provenance: adjustedProvenance,
    fallbackSnapshot: {
      cacheKey,
      cacheTs: cached.ts,
      cacheAgeMs: cached.ageMs,
    },
    degradedMeta: {
      reason: 'quota-exceeded',
      recoveredFromCache: true,
      cacheKey,
      cacheTs: cached.ts,
      cacheAgeMs: cached.ageMs,
      fallbackAt,
      liveError: message,
    },
  }
}

/**
 * @param {any} payload
 * @param {{ data?: any, source?: string }} [options]
 */
function normalizeFinMindStatePayload(payload = {}, { data, source = 'finmind' } = {}) {
  const safeData = Array.isArray(data) ? data : Array.isArray(payload?.data) ? payload.data : []
  const degradedMeta =
    payload?.degradedMeta && typeof payload.degradedMeta === 'object' ? payload.degradedMeta : {}
  const degraded = payload?.degraded === true
  const reason =
    String(degradedMeta.reason || payload?.reason || '').trim() ||
    (degraded ? classifyFinMindErrorMessage(payload?.error || payload?.warning) : '')
  const provenance = buildFinMindProvenance(payload, { source })
  attachSourceProvenance(safeData, provenance)

  return {
    data: safeData,
    ...projectFinMindRangeMetadata(payload),
    ...(payload?.absence ? { absence: payload.absence } : {}),
    isStale: degraded,
    error:
      degraded || reason
        ? {
            reason: reason || 'analysis-unavailable',
            message:
              String(degradedMeta.liveError || payload?.warning || payload?.error || '').trim() ||
              null,
            fallbackAt: String(degradedMeta.fallbackAt || '').trim() || null,
            snapshotDate: String(degradedMeta.snapshotDate || '').trim() || null,
            attempts: toNullableNumber(degradedMeta.attempts),
          }
        : null,
    degraded,
    fetchedAt: String(payload?.fetchedAt || '').trim() || null,
    source: String(payload?.source || source).trim() || source,
    provenance,
    fallbackSnapshot:
      payload?.fallbackSnapshot && typeof payload.fallbackSnapshot === 'object'
        ? payload.fallbackSnapshot
        : null,
  }
}

async function fetchFinMindWithBoundaryState(
  datasetKey,
  code,
  request = {},
  options = {},
  scope = 'route'
) {
  const datasetConfig = getFinMindDatasetConfig(datasetKey)
  if (!datasetConfig) {
    throw new Error(`Unsupported FinMind dataset: ${datasetKey}`)
  }

  const effectiveRequest = mergeRequestWithBoundaryOptions(request, options)
  const { startDate, endDate, finmindDataset } = resolveFinMindDatasetRequest(
    datasetKey,
    effectiveRequest
  )
  const officialOnly = isOfficialOnlyDataset(datasetConfig)
  const market = normalizeMarketContext(effectiveRequest?.market || options?.market || 'auto')
  const officialFirstEnabled = shouldFetchOfficialFirst(datasetKey, scope, options)
  const officialQueryRange = officialFirstEnabled
    ? resolveOfficialFirstQueryRange({ startDate, endDate, request: effectiveRequest })
    : null
  const finmindEndDate =
    officialFirstEnabled && officialQueryRange?.mode === 'range'
      ? officialQueryRange.endDate
      : endDate
  const cacheOk = options?.cacheOk === true || effectiveRequest?.cacheOk === true
  const requestedForceFresh = options?.forceFresh ?? effectiveRequest?.forceFresh
  const cacheKey = getCacheKey(datasetKey, code, startDate, finmindEndDate, scope)
  // sourceAdapter imports this client through other adapters. Defer sidecar
  // policy until first use, when its provenance constants are initialized.
  checkEmptySidecarsOnce()
  const cached = readCacheEntry(cacheKey, { allowStale: true, removeExpired: false })
  const hasFreshCache = cached && !cached.isExpired
  // forceFresh contract (PR 1 stop-bleeding): only 'unconditional' bypasses fresh cache.
  // `true` / 'cache-stale-only' / undefined / false all respect fresh cache to avoid
  // quota burst on routine retries. Stale cache still falls through to a fresh fetch.
  const bypassCache = requestedForceFresh === 'unconditional'
  const emptyOutcome = !bypassCache && readFreshEmptyOutcome(cached)
  if (emptyOutcome) return emptyOutcome
  if (hasFreshCache && !bypassCache) return buildCachedFinMindState(cached)

  // Wave 4 (Codex Round 12 LGTM v4): active-fetch dedupe. See
  // `activeInFlightFinMind` declaration for rationale.
  const activeDedupeKey = `${scope}:${datasetKey}:${code}:${startDate || ''}:${
    finmindEndDate || ''
  }:${cacheOk ? '1' : '0'}:${market}`
  const existingActive = activeInFlightFinMind.get(activeDedupeKey)
  if (existingActive) return /** @type {Promise<any>} */ (existingActive)

  let promise
  promise = (async () => {
    return _fetchFinMindBoundaryStateImpl({
      datasetKey,
      datasetConfig,
      code,
      options,
      scope,
      effectiveRequest,
      startDate,
      endDate,
      finmindDataset,
      finmindEndDate,
      officialOnly,
      market,
      officialFirstEnabled,
      officialQueryRange,
      cacheOk,
      cacheKey,
      cached,
    })
  })()
  activeInFlightFinMind.set(activeDedupeKey, promise)
  try {
    return await promise
  } finally {
    if (activeInFlightFinMind.get(activeDedupeKey) === promise) {
      activeInFlightFinMind.delete(activeDedupeKey)
    }
  }
}

/**
 * Wave 4 inner worker. The dedupe wrapper above delegates here
 * once the active-fetch map has been registered. All the existing
 * official-first → FinMind fallback → cache write logic lives here.
 *
 * @param {{
 *   datasetKey: string,
 *   datasetConfig: any,
 *   code: string,
 *   options: any,
 *   scope: 'route' | 'upstream',
 *   effectiveRequest: any,
 *   startDate: string,
 *   endDate: string,
 *   finmindDataset: string,
 *   finmindEndDate: string,
 *   officialOnly: boolean,
 *   market: string,
 *   officialFirstEnabled: boolean,
 *   officialQueryRange: any,
 *   cacheOk: boolean,
 *   cacheKey: string,
 *   cached: any,
 * }} ctx
 */
async function _fetchFinMindBoundaryStateImpl(ctx) {
  const {
    datasetKey,
    code,
    options,
    scope,
    effectiveRequest: _effReq,
    startDate,
    endDate,
    finmindDataset,
    finmindEndDate,
    officialOnly,
    market,
    officialFirstEnabled,
    officialQueryRange,
    cacheOk,
    cacheKey,
    cached,
  } = ctx
  void _effReq // keep destructure for context completeness without warning
  let finmindFallbackReason = null
  if (officialFirstEnabled && (officialQueryRange?.mode === 'single' || officialOnly)) {
    const officialFetcher = getOfficialFirstFetcher(datasetKey)
    const officialResult = await officialFetcher(code, {
      startDate,
      endDate,
      daysRequested: officialQueryRange.daysRequested,
      market,
      timeoutMs: Number(options?.officialTimeoutMs) || OFFICIAL_FIRST_TIMEOUT_MS,
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
    })

    if (isSuccessfulOfficialResult(officialResult)) {
      const state = buildOfficialState(officialResult?.data, officialResult?.provenance)
      if (state.data.length > 0 || officialOnly) {
        writeCache(cacheKey, state.data, state.provenance)
      }
      if (state.data.length > 0) return state
      if (officialOnly) return state
    }

    if (officialOnly) {
      return buildOfficialState([], officialResult?.provenance || { source: 'fallback' })
    }

    finmindFallbackReason = officialFallbackReasonForProvenance(officialResult?.provenance, market)
  }

  if (officialOnly) {
    return buildOfficialState([], {
      source: 'fallback',
      freshness: 'fallback',
      fallbackReason: 'unsupported-dataset',
    })
  }

  const url =
    scope === 'upstream'
      ? buildUpstreamUrl({ finmindDataset, code, startDate, endDate: finmindEndDate })
      : buildRouteUrl({ datasetKey, code, startDate, endDate: finmindEndDate, cacheOk, market })
  const requestedTimeoutMs = Number(options?.timeoutMs)
  // PR-B R11: bump default client timeout from 10s → 15s. The
  // route's official-first path (OFFICIAL_FIRST_TIMEOUT_MS=6s) can
  // chain into a FinMind fallback (~3-5s), so a 10s client cap
  // aborted live institutional/valuation fetches before the server
  // could respond. Aborted fetches were stamping the governor's
  // degraded-cooldown cache, locking every retry within the 60s
  // window to a 0-row degraded response — drawer flow bars showed
  // the "法人動向還在補" empty state indefinitely.
  const timeoutMs =
    Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0 ? requestedTimeoutMs : 15000

  // Wave 4 (Codex Round 12 LGTM v4): propagate priority through the
  // slot acquire. Hook's `enrichOne(activeStockCode)` passes
  // `priority: 'active'` so the active drawer code's slot waits
  // are drained ahead of background batch holdings.
  const priority = options?.priority === 'active' ? 'active' : 'normal'
  await acquireFinMindSlot({ priority })
  try {
    assertNotAborted(options?.signal)
    const response = await retryWithBackoff(
      async () =>
        fetch(url, {
          signal: buildRequestSignal({ timeoutMs, signal: options?.signal }),
        }),
      {
        shouldRetry: isRetryableFinMindFailure,
      }
    )

    if (!response.ok) {
      const err = scope === 'upstream' ? {} : await response.json().catch(() => ({}))
      if (scope === 'upstream') {
        throw createFinMindHttpError(
          `FinMind ${finmindDataset} failed (${response.status})`,
          response.status
        )
      }
      throw createFinMindHttpError(
        err.error || err.message || `FinMind ${datasetKey} failed (${response.status})`,
        response.status,
        err
      )
    }

    let json = await response.json()
    if (
      !Array.isArray(json?.data) ||
      (json.code != null && String(json.code) !== String(code)) ||
      (scope === 'route' && json.dataset != null && json.dataset !== datasetKey)
    ) {
      json = {
        ...json,
        data: [],
        degraded: true,
        degradedMeta: { reason: 'upstream-schema-error' },
      }
    }
    const data = Array.isArray(json?.data) ? json.data : []
    const state = normalizeFinMindStatePayload(json, {
      data,
      source: scope === 'upstream' ? 'finmind-upstream' : 'finmind',
    })

    if (scope === 'route' && state.degraded) {
      if (isQuotaError(state) && cached) {
        console.warn(`[finmindClient] quota burst; fallback to cache for ${cacheKey}`, {
          datasetKey,
          code,
          cacheAgeMs: cached.ageMs,
        })
        return buildCachedFinMindState(cached, {
          fallback: true,
          cacheKey,
          error: state.error,
          current: state,
        })
      }
      return state
    }

    const finalState = addOfficialFallbackReason(state, finmindFallbackReason)
    // An empty current response still reports its own absence/diagnostics, but
    // cannot replace a positive last-good needed by a later quota fallback.
    if (finalState.data.length > 0 || !cached?.data?.length) {
      writeCache(cacheKey, finalState.data, finalState.provenance, finalState)
    } else {
      rememberEmptyOutcome(cacheKey, finalState)
    }
    return finalState
  } catch (error) {
    if (isAbortError(error)) throw error
    if (isQuotaError(error) && cached) {
      console.warn(`[finmindClient] quota burst; fallback to cache for ${cacheKey}`, {
        datasetKey,
        code,
        cacheAgeMs: cached.ageMs,
      })
      return buildCachedFinMindState(cached, { fallback: true, cacheKey, error })
    }
    throw error
  } finally {
    releaseFinMindSlot()
  }
}

async function fetchFinMindWithBoundary(
  datasetKey,
  code,
  request = {},
  options = {},
  scope = 'route'
) {
  const state = await fetchFinMindWithBoundaryState(datasetKey, code, request, options, scope)
  return state.data
}

export async function fetchFinMindDatasetState(datasetKey, code, request = {}, options = {}) {
  return fetchFinMindWithBoundaryState(datasetKey, code, request, options, 'route')
}

export async function fetchFinMindDataset(datasetKey, code, request = {}, options = {}) {
  return fetchFinMindWithBoundary(datasetKey, code, request, options, 'route')
}

export async function fetchFinMindRawDataset(datasetKey, code, request = {}, options = {}) {
  return fetchFinMindWithBoundary(datasetKey, code, request, options, 'upstream')
}

/**
 * @param {string} finmindDataset
 * @param {{ code?: string, startDate?: string, endDate?: string }} [params]
 * @param {any} [options]
 */
export async function fetchCustomFinMindRawDataset(
  finmindDataset,
  { code, startDate = '', endDate = '' } = {},
  options = {}
) {
  const cacheKey = getCacheKey(`custom-${finmindDataset}`, code, startDate, endDate, 'upstream')
  const requestedForceFresh = options?.forceFresh
  const cached = readCacheEntry(cacheKey, { allowStale: true, removeExpired: false })
  const hasFreshCache = cached && !cached.isExpired
  const bypassCache = requestedForceFresh === 'unconditional'
  if (hasFreshCache && !bypassCache) return cached.data
  const requestedTimeoutMs = Number(options?.timeoutMs)
  const timeoutMs =
    Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0 ? requestedTimeoutMs : 10000

  await acquireFinMindSlot()
  try {
    assertNotAborted(options?.signal)
    const response = await retryWithBackoff(
      async () =>
        fetch(
          buildUpstreamUrl({
            finmindDataset,
            code,
            startDate,
            endDate,
          }),
          {
            signal: buildRequestSignal({ timeoutMs, signal: options?.signal }),
          }
        ),
      {
        shouldRetry: isRetryableFinMindFailure,
      }
    )

    if (!response.ok) {
      throw createFinMindHttpError(
        `FinMind ${finmindDataset} failed (${response.status})`,
        response.status
      )
    }

    const json = await response.json()
    if (
      !Array.isArray(json?.data) ||
      (code != null && json.code != null && String(json.code) !== String(code))
    ) {
      throw new FinMindApiError('FinMind upstream schema error', {
        status: null,
        code: 'upstream_schema_error',
      })
    }
    const data = json.data
    writeCache(cacheKey, data)
    return data
  } catch (error) {
    if (isAbortError(error)) throw error
    if (isQuotaError(error) && cached) {
      console.warn(`[finmindClient] quota burst; fallback to cache for ${cacheKey}`, {
        finmindDataset,
        code,
        cacheAgeMs: cached.ageMs,
      })
      return Array.isArray(cached.data) ? cached.data : []
    }
    throw error
  } finally {
    releaseFinMindSlot()
  }
}
