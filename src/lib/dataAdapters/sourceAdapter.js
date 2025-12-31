// @ts-check

/**
 * Source adapter contract (JSDoc typedef, not runtime/TS interface).
 *
 * - IStockDataSource: shape that adapters MUST conform to (typedef only)
 * - Runtime helpers: normalizeSourceProvenance / attachSourceProvenance / createSourceResult
 *
 * If future migration to TS, this becomes `interface IStockDataSource`.
 * For now, contract is enforced via JSDoc + tests.
 */

import { fetchFinMindRevenueRow } from './finmindRevenueAdapter.js'
import { normalizeSourceFetchOutcome, tryMultiSource } from './multiSourceFallback.js'
import { fetchMonthlyRevenue as fetchMopsMonthlyRevenue } from './twsePublicAdapter.js'

// R5: keep shadow cross-check bounded under the primary-first SLA.
const DEFAULT_SHADOW_TIMEOUT_MS = 500

export const SOURCE_PROVENANCE_SOURCES = Object.freeze([
  'finmind',
  'twse',
  'tpex',
  'mops',
  'rss',
  'cnyes',
  'fallback',
])

export const SOURCE_FRESHNESS_STATES = Object.freeze([
  'live',
  'fresh',
  'cached',
  'stale',
  'fallback',
  'unpublished',
])

/**
 * @typedef {'finmind'|'twse'|'tpex'|'mops'|'rss'|'cnyes'|'fallback'} SourceName
 * @typedef {'live'|'fresh'|'cached'|'stale'|'fallback'|'unpublished'} SourceFreshness
 *
 * @typedef {{
 *   source: SourceName,
 *   fetchedAt: string,
 *   freshness: SourceFreshness,
 *   preliminary: boolean,
 *   fallbackReason: string | null,
 * }} SourceProvenance
 *
 * @typedef {{
 *   date: string | null,
 *   reason: string,
 * }} AdapterError
 *
 * @typedef {{
 *   asOf?: unknown,
 *   source?: unknown,
 *   isPartial?: boolean,
 *   missingFields?: unknown[],
 *   errors?: unknown[],
 *   coreObservations?: unknown,
 *   rangeCoverage?: unknown,
 * }} AdapterResultMetadata
 *
 * @template T
 * @typedef {{
 *   rows: T[],
 *   asOf: string | null,
 *   source: SourceName,
 *   isPartial: boolean,
 *   missingFields: string[],
 *   errors: AdapterError[],
 *   coreObservations?: unknown,
 *   rangeCoverage?: unknown,
 * }} AdapterResult
 *
 * @template T
 * @typedef {AdapterResult<T> & {
 *   data: T | null,
 *   provenance: SourceProvenance,
 * }} SourceResult
 *
 * @template TQuery
 * @template TData
 * @typedef {{
 *   name: string,
 *   fetch(query: TQuery): Promise<SourceResult<TData>>,
 *   canSatisfy(query: TQuery): boolean,
 * }} IStockDataSource
 */

function normalizeText(value = '') {
  return String(value ?? '').trim()
}

function toIsoTimestamp(value = null) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()

  const text = normalizeText(value)
  if (text) {
    const parsed = new Date(text)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }

  return new Date().toISOString()
}

/**
 * @param {unknown} value
 * @param {SourceName} [fallback='fallback']
 * @returns {SourceName}
 */
export function normalizeSourceName(value, fallback = 'fallback') {
  const normalized = normalizeText(value).toLowerCase()
  if (normalized.includes('twse')) return 'twse'
  if (normalized.includes('tpex')) return 'tpex'
  if (normalized.includes('mops')) return 'mops'
  if (normalized.includes('rss') || normalized.includes('google news')) return 'rss'
  if (normalized.includes('cnyes')) return 'cnyes'
  if (normalized.includes('finmind')) return 'finmind'
  if (SOURCE_PROVENANCE_SOURCES.includes(/** @type {SourceName} */ (normalized))) {
    return /** @type {SourceName} */ (normalized)
  }
  return fallback
}

/**
 * @param {unknown} value
 * @param {SourceFreshness} [fallback='live']
 * @returns {SourceFreshness}
 */
export function normalizeSourceFreshness(value, fallback = 'live') {
  const normalized = normalizeText(value).toLowerCase()
  if (SOURCE_FRESHNESS_STATES.includes(/** @type {SourceFreshness} */ (normalized))) {
    return /** @type {SourceFreshness} */ (normalized)
  }
  return fallback
}

/**
 * @param {unknown} reason
 * @returns {string | null}
 */
export function normalizeFallbackReason(reason) {
  const reasonRecord =
    reason && typeof reason === 'object' ? /** @type {Record<string, unknown>} */ (reason) : null
  const structuredStatus = Number(reasonRecord?.status)
  if (Number.isInteger(structuredStatus) && structuredStatus >= 500 && structuredStatus <= 599) {
    return 'http-5xx'
  }
  const text = normalizeText(
    reasonRecord
      ? reasonRecord.reason || reasonRecord.message || reasonRecord.status || reasonRecord.name
      : reason
  )
  if (!text) return null

  // URLs often contain `response=json`; that is transport context, not
  // evidence of a parser failure. Remove URL-like tokens before semantic
  // classification while retaining status text around them.
  const classificationText = text.replace(/\bhttps?:\/\/\S+|\/\S*[?&][^\s]*/gi, '')

  if (text === 'invalid-provenance-shape') return text
  if (
    /quota|upper limit|rate limit|429|402|quota-exceeded|quota-exhausted/i.test(classificationText)
  ) {
    return 'quota-exhausted'
  }
  if (
    /\bpars(?:e|ed|er|es|ing)\b|\bjson\b|syntax|invalid|unsupported|no_target_data|not found|找不到/i.test(
      classificationText
    )
  ) {
    return 'parse-failed'
  }
  if (
    /timeout|timed out|abort|api-timeout|upstream_error/i.test(classificationText) ||
    /(?:^|\D)5\d{2}(?!\d)/.test(classificationText)
  ) {
    return 'http-5xx'
  }
  return text
}

/**
 * @param {Partial<SourceProvenance>} [input]
 * @param {Partial<SourceProvenance>} [defaults]
 * @returns {SourceProvenance}
 */
export function normalizeSourceProvenance(input = {}, defaults = {}) {
  const merged = {
    ...defaults,
    ...input,
  }
  const fallbackSource = defaults.source || 'fallback'
  const fallbackFreshness = defaults.freshness || 'live'

  return {
    source: normalizeSourceName(merged.source, fallbackSource),
    fetchedAt: toIsoTimestamp(merged.fetchedAt || defaults.fetchedAt),
    freshness: normalizeSourceFreshness(merged.freshness, fallbackFreshness),
    preliminary: merged.preliminary === true,
    fallbackReason: normalizeFallbackReason(merged.fallbackReason),
  }
}

/**
 * @param {unknown} value
 * @returns {value is SourceProvenance}
 */
export function isSourceProvenance(value) {
  if (!value || typeof value !== 'object') return false
  const provenance = /** @type {Record<string, unknown>} */ (value)
  return (
    SOURCE_PROVENANCE_SOURCES.includes(/** @type {SourceName} */ (provenance.source)) &&
    typeof provenance.fetchedAt === 'string' &&
    !Number.isNaN(new Date(provenance.fetchedAt).getTime()) &&
    SOURCE_FRESHNESS_STATES.includes(/** @type {SourceFreshness} */ (provenance.freshness)) &&
    typeof provenance.preliminary === 'boolean' &&
    (provenance.fallbackReason == null || typeof provenance.fallbackReason === 'string')
  )
}

function normalizeMissingFields(values = []) {
  if (!Array.isArray(values)) return []
  return [...new Set(values.map((value) => normalizeText(value)).filter(Boolean))]
}

function deriveRowsAsOf(rows = []) {
  const values = rows
    .map((row) => {
      if (!row || typeof row !== 'object') return ''
      const record = /** @type {Record<string, unknown>} */ (row)
      return normalizeText(record.asOf || record.date || record.announcedAt)
    })
    .filter(Boolean)
  return values.length > 0 ? values.sort().at(-1) || null : null
}

function normalizeAdapterErrors(values = []) {
  if (!Array.isArray(values)) return []
  return values
    .map((value) => {
      const record =
        value && typeof value === 'object' ? /** @type {Record<string, unknown>} */ (value) : null
      const rawReason = record ? record.reason || record.error || record.message || value : value
      // Preserve the canonical typed day error; legacy fallback text keeps its policy.
      const reason =
        rawReason === 'timeout' ? 'timeout' : normalizeFallbackReason(rawReason) || 'unknown'
      const date = normalizeText(record?.date) || null
      return { date, reason }
    })
    .filter((value, index, all) => {
      const key = `${value.date || ''}|${value.reason}`
      return (
        all.findIndex((candidate) => `${candidate.date || ''}|${candidate.reason}` === key) ===
        index
      )
    })
}

/**
 * Canonical adapter result contract. Compatibility wrappers below expose the
 * same fields while retaining their legacy `data` and array return shapes.
 *
 * @template T
 * @param {T[]} rows
 * @param {AdapterResultMetadata} [metadata]
 * @returns {AdapterResult<T>}
 */
export function createAdapterResult(rows, metadata = {}) {
  const normalizedRows = Array.isArray(rows) ? rows : []
  const errors = normalizeAdapterErrors(metadata.errors)
  return {
    rows: normalizedRows,
    asOf: normalizeText(metadata.asOf) || deriveRowsAsOf(normalizedRows),
    source: normalizeSourceName(metadata.source),
    isPartial: metadata.isPartial === true || (normalizedRows.length > 0 && errors.length > 0),
    missingFields: normalizeMissingFields(metadata.missingFields),
    errors,
    ...(metadata.rangeCoverage ? { rangeCoverage: metadata.rangeCoverage } : {}),
    ...(metadata.coreObservations !== undefined
      ? { coreObservations: metadata.coreObservations }
      : {}),
  }
}

/**
 * Attach the typed result fields non-enumerably to a legacy array. Existing
 * JSON/equality consumers keep seeing an array, while contract-aware callers
 * can read `rows`, `isPartial`, exact errors, and nullable missing fields.
 *
 * @template T
 * @param {T[]} rows
 * @param {AdapterResultMetadata} [metadata]
 * @returns {T[] & AdapterResult<T>}
 */
export function attachAdapterResultMetadata(rows, metadata = {}) {
  const normalizedRows = Array.isArray(rows) ? rows : []
  const resultRows = Object.isExtensible(normalizedRows) ? normalizedRows : [...normalizedRows]
  const result = createAdapterResult(resultRows, metadata)
  for (const [key, value] of Object.entries(result)) {
    Object.defineProperty(resultRows, key, {
      value,
      enumerable: false,
      configurable: true,
      writable: true,
    })
  }
  return /** @type {T[] & AdapterResult<T>} */ (resultRows)
}

/**
 * @template T
 * @param {T | null} data
 * @param {Partial<SourceProvenance>} provenance
 * @param {AdapterResultMetadata} [metadata]
 * @returns {SourceResult<T>}
 */
export function createSourceResult(data, provenance, metadata = {}) {
  const normalizedProvenance = normalizeSourceProvenance(provenance)
  const rows = Array.isArray(data) ? data : data == null ? [] : [data]
  const dataRecord =
    data && typeof data === 'object' ? /** @type {Record<string, unknown>} */ (data) : {}
  const hasExplicitErrors = Object.prototype.hasOwnProperty.call(metadata, 'errors')
  const inheritedErrors = Array.isArray(dataRecord.errors) ? dataRecord.errors : null
  const fallbackErrors =
    data == null && normalizedProvenance.fallbackReason
      ? [{ date: null, reason: normalizedProvenance.fallbackReason }]
      : []
  const contract = createAdapterResult(rows, {
    asOf: metadata.asOf ?? dataRecord.asOf,
    source: metadata.source ?? dataRecord.source ?? normalizedProvenance.source,
    isPartial: metadata.isPartial ?? dataRecord.isPartial === true,
    missingFields: metadata.missingFields ?? dataRecord.missingFields,
    rangeCoverage: metadata.rangeCoverage ?? dataRecord.rangeCoverage,
    coreObservations: metadata.coreObservations ?? dataRecord.coreObservations,
    errors: hasExplicitErrors ? metadata.errors : inheritedErrors || fallbackErrors,
  })
  return {
    ...contract,
    data: data ?? null,
    provenance: normalizedProvenance,
  }
}

/**
 * Attach provenance as non-enumerable property.
 *
 * CAVEAT: JSON.stringify / spread / structuredClone / Object.assign /
 * Object.keys / for...in do not preserve non-enumerable provenance. For
 * cross-reload or cache persistence, callers MUST also write to the explicit
 * `dossier.sources` map (see holdingDetailDossier.js buildDossierSources).
 *
 * @template T
 * @param {T} value
 * @param {Partial<SourceProvenance>} provenance
 * @param {{ enumerable?: boolean }} [options]
 * @returns {T}
 */
export function attachSourceProvenance(value, provenance, options = {}) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value

  try {
    Object.defineProperty(value, 'provenance', {
      value: normalizeSourceProvenance(provenance),
      enumerable: options.enumerable === true,
      configurable: true,
      writable: true,
    })
  } catch {
    // Frozen upstream payloads should still be usable; callers can read the
    // returned data even when provenance cannot be attached in-place.
  }

  return value
}

/**
 * @param {unknown} value
 * @returns {SourceProvenance | null}
 */
export function readSourceProvenance(value) {
  if (!value || typeof value !== 'object') return null
  const provenance = /** @type {{ provenance?: unknown }} */ (value).provenance
  return isSourceProvenance(provenance) ? provenance : null
}

/**
 * @template TQuery
 * @template TData
 * @param {{
 *   name: string,
 *   source: SourceName,
 *   fetch: (query: TQuery) => Promise<TData>,
 *   canSatisfy?: (query: TQuery) => boolean,
 *   freshness?: SourceFreshness,
 *   preliminary?: boolean,
 * }} config
 * @returns {IStockDataSource<TQuery, TData>}
 */
export function createStockDataSource(config) {
  const canSatisfy = typeof config.canSatisfy === 'function' ? config.canSatisfy : () => true

  return {
    name: config.name,
    canSatisfy,
    async fetch(query) {
      const fetchedAt = new Date().toISOString()
      const baseProvenance = {
        source: config.source,
        fetchedAt,
        freshness: config.freshness || 'live',
        preliminary: config.preliminary === true,
        fallbackReason: null,
      }

      if (!canSatisfy(query)) {
        return createSourceResult(null, {
          ...baseProvenance,
          freshness: 'fallback',
          fallbackReason: 'parse-failed',
        })
      }

      try {
        const data = await config.fetch(query)
        const attached = readSourceProvenance(data)
        return createSourceResult(data, attached || baseProvenance)
      } catch (error) {
        return createSourceResult(null, {
          ...baseProvenance,
          freshness: 'fallback',
          fallbackReason: normalizeFallbackReason(error) || 'http-5xx',
        })
      }
    },
  }
}

function createShadowTimeoutError() {
  const error = new Error('shadow timeout')
  error.name = 'ShadowTimeoutError'
  return error
}

function isShadowTimeoutError(error) {
  return error?.name === 'ShadowTimeoutError'
}

function normalizeShadowTimeoutMs(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : DEFAULT_SHADOW_TIMEOUT_MS
}

async function fetchOptionalShadowSource(
  name,
  shadowFetch,
  { timeoutMs = DEFAULT_SHADOW_TIMEOUT_MS } = {}
) {
  let timeoutId = null
  try {
    const shadowBudget = normalizeShadowTimeoutMs(timeoutMs)
    const raw = await Promise.race([
      shadowFetch,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(createShadowTimeoutError()), shadowBudget)
      }),
    ])
    return normalizeSourceFetchOutcome(name, raw)
  } catch (error) {
    if (isShadowTimeoutError(error)) {
      return {
        value: null,
        source: name,
        fetchedAt: new Date().toISOString(),
        freshness: 'stale',
        status: 'timeout',
        error: 'shadow timeout',
        reason: 'exceeded-shadow-budget',
      }
    }
    return normalizeSourceFetchOutcome(name, {
      value: null,
      fetchedAt: new Date().toISOString(),
      freshness: 'stale',
      // safe-error-render: internal adapter provenance/log metadata, not user UI.
      error: String(error?.message || error || 'source failed'),
      // safe-error-render: internal adapter provenance/log metadata, not user UI.
      reason: /quota|rate|429|limit/i.test(String(error?.message || error || ''))
        ? 'rate-limited'
        : 'parse-error',
    })
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

/**
 * Multi-source fallback for monthly revenue.
 *
 * SLA: primary-first bounded wait. MOPS remains the canonical primary path.
 * FinMind shadow runs alongside primary with a small budget (default 500ms)
 * for cross-check.
 * If shadow exceeds budget, primary returns immediately with shadow.status='timeout'.
 *
 * Total wall-time <= max(primary fetch, shadow budget) + small overhead.
 *
 * @param {string} code
 * @param {number} year
 * @param {number} month
 * @param {{
 *   origin?: string,
 *   fetchImpl?: typeof fetch,
 *   fetchMops?: () => Promise<any>,
 *   fetchFinMind?: () => Promise<any>,
 *   fetchFinMindImpl?: typeof fetch,
 *   includeShadow?: boolean,
 *   shadowTimeoutMs?: number,
 * }} [options]
 */
export async function fetchMonthlyRevenueMultiSource(code, year, month, options = {}) {
  const fetchImpl = options.fetchImpl || fetch
  const fetchMops =
    options.fetchMops ||
    (() => fetchMopsMonthlyRevenue(code, year, month, { origin: options.origin, fetchImpl }))
  const fetchFinMind =
    options.fetchFinMind ||
    (() =>
      fetchFinMindRevenueRow(code, year, month, {
        origin: options.origin,
        fetchImpl: options.fetchFinMindImpl || fetchImpl,
      }))
  const includeShadow = options.includeShadow !== false
  const shadowFetch = includeShadow ? Promise.resolve().then(fetchFinMind) : null
  const shadowResult = shadowFetch
    ? fetchOptionalShadowSource('finmind', shadowFetch, {
        timeoutMs: options.shadowTimeoutMs,
      })
    : null

  const result = await tryMultiSource([
    { name: 'mops', fetch: fetchMops },
    { name: 'finmind', fetch: shadowFetch ? () => shadowFetch : fetchFinMind },
  ])

  if (!shadowResult || result.fallbackRank !== 0) return result

  const shadow = await shadowResult
  return {
    ...result,
    shadowSources: [...result.shadowSources, shadow],
  }
}
