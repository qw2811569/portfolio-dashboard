// @ts-check
import { computeTradingDayLag, isTradingDay, resolveLastTradingDayKey } from './market.js'

/** Marker degree is relative to the request bound's expected close, even on weekends/holidays. */
export function chipsTradingDayLag(owningDay, requestBound) {
  return computeTradingDayLag(owningDay, resolveLastTradingDayKey(requestBound))
}

/** @param {any} payload */
export function hasChipsAwaiting(payload) {
  const awaiting = payload?.meta?.sections?.holdings?.dayCompleteness?.awaiting
  return Array.isArray(awaiting) && awaiting.length > 0
}

export const CHIPS_OVERVIEW_CONTRACT_VERSION = 'chips-overview-v2'
export const CHIPS_OVERVIEW_HEALTHY_STALE_MS = 60 * 60 * 1000
export const CHIPS_OVERVIEW_DEGRADED_STALE_MS = 60 * 1000

const CHIPS_PROVENANCE_STATUSES = new Set(['live', 'fallback', 'degraded', 'unavailable', 'demo'])
const DEGRADED_SECTION_STATUSES = new Set(['read-error', 'invalid-snapshot'])
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeChipsPortfolioId(value) {
  return String(value || '').trim()
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeChipsTradingDay(value) {
  const normalized = String(value || '').trim()
  return ISO_DATE_PATTERN.test(normalized) ? normalized : null
}

/**
 * Structural authenticity boundary for a normalized sector-flow candidate.
 * The candidate's trading day must come from its owning snapshot adapter; an
 * ISO build timestamp (`sectorFlow.asOf`) is deliberately not accepted here.
 *
 * @param {any} payload
 * @returns {boolean}
 */
export function isVerifiedSectorFlow(payload) {
  const rows = payload?.rows
  const resolvedTradingDay = payload?.resolvedTradingDay
  const hasValidRow =
    Array.isArray(rows) &&
    rows.some((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      const sectorCode = String(row.sectorCode || '').trim()
      const amount = row.amt
      return (
        Boolean(sectorCode) &&
        (amount === null || (typeof amount === 'number' && Number.isFinite(amount)))
      )
    })

  return hasValidRow && normalizeChipsTradingDay(resolvedTradingDay) !== null
}

/** @param {unknown} day @returns {boolean} */
export function isCanonicalSectorTradingDay(day) {
  return typeof day === 'string' && normalizeChipsTradingDay(day) === day && isTradingDay(day)
}

/**
 * Request certification is stricter than the legacy structural/identity parser.
 * Owning and request days must be exact canonical trading keys; build/core dates
 * cannot certify a candidate, and a later owning day cannot serve this request.
 * @param {any} payload
 * @param {unknown} requestedDay
 * @returns {boolean}
 */
export function isSectorFlowCertifiedForRequest(payload, requestedDay) {
  const ownDay = payload?.resolvedTradingDay
  return (
    isVerifiedSectorFlow(payload) &&
    isCanonicalSectorTradingDay(ownDay) &&
    isCanonicalSectorTradingDay(requestedDay) &&
    ownDay <= requestedDay
  )
}

/**
 * Read compact attempt metadata without inventing legacy success lineage.
 * Unknown window completeness is a valid successful build, unlike missing or
 * malformed latest-update metadata. Raw diagnostics never leave this boundary.
 * @param {any} value
 * @param {unknown} owningDay
 */
export function readSectorFlowAttempt(value, owningDay) {
  const day = normalizeChipsTradingDay(owningDay)
  const statuses = ['ok', 'partial', 'unknown', 'failed', 'empty', 'skipped']
  if (
    !day ||
    !value ||
    value.schemaVersion !== 1 ||
    typeof value.attemptId !== 'string' ||
    !value.attemptId.trim() ||
    value.requestedTradingDay !== day ||
    !statuses.includes(value.status) ||
    !['attemptedAt', 'completedAt'].every(
      (key) =>
        typeof value[key] === 'string' &&
        /^\d{4}-\d{2}-\d{2}T/.test(value[key]) &&
        Number.isFinite(Date.parse(value[key]))
    ) ||
    Date.parse(value.completedAt) < Date.parse(value.attemptedAt) ||
    !Array.isArray(value.errors) ||
    !value.sources ||
    typeof value.sources !== 'object' ||
    Array.isArray(value.sources) ||
    ![true, false, null].includes(value.isPartial) ||
    (value.status === 'ok' && (value.isPartial !== false || value.failedStage !== null)) ||
    (value.status === 'partial' && (value.isPartial !== true || value.failedStage !== null)) ||
    (value.status === 'unknown' && (value.isPartial !== null || value.failedStage !== null)) ||
    (value.status === 'failed' &&
      (!['catalog', 'build'].includes(value.failedStage) || value.isPartial !== null)) ||
    (['empty', 'skipped'].includes(value.status) && value.failedStage !== null)
  )
    return null
  const safeReasons = new Set([
    'shape-mismatch',
    'catalog-empty',
    'timeout',
    'rate_limited',
    'close_fetch_failed',
    't86_fetch_failed',
    'missing_close',
    'missing_t86',
    'no_joined_rows',
    'budget-exhausted',
    'sector-build-failed',
    'unknown-source-error',
  ])
  const ids = {
    catalog: 'twse:t187ap03_L',
    close: 'finmind:TaiwanStockPrice',
    institutional: 'twse:T86',
  }
  return {
    schemaVersion: 1,
    attemptId: value.attemptId,
    requestedTradingDay: day,
    attemptedAt: value.attemptedAt,
    completedAt: value.completedAt,
    status: value.status,
    isPartial: value.isPartial,
    failedStage: value.failedStage,
    errors: value.errors.map((entry) => ({
      date: normalizeChipsTradingDay(entry?.date),
      reason: safeReasons.has(entry?.reason) ? entry.reason : 'unknown-source-error',
    })),
    sources: Object.fromEntries(
      Object.entries(ids).map(([key, id]) => [key, value.sources[key] === id ? id : null])
    ),
  }
}

/**
 * Source-gated client LKG has no authority over the request's latest attempt or core date.
 * Its verified market pair is borrowed degraded with the original build time;
 * cached request overlays are cleared and remain explicitly unavailable.
 * @param {any} candidate
 * @param {any} currentSection
 * @param {unknown} requestedDay
 */
export function projectSectorFlowLastGood(candidate, currentSection, requestedDay) {
  if (!isSectorFlowCertifiedForRequest(candidate, requestedDay)) return null
  const { heldHero: _heldHero, ...market } = candidate
  const build = readSectorFlowAttempt(
    candidate.provenance?.buildResult,
    candidate.resolvedTradingDay
  )
  const candidateSource =
    build && ['ok', 'partial', 'unknown'].includes(build.status) ? build : null
  const provenance = {
    ...candidate.provenance,
    ...currentSection,
    resolvedTradingDay: candidate.resolvedTradingDay,
    tier: 'tier2',
    status: 'degraded',
    isFallback: true,
    clientLastGood: true,
    candidateSource,
    buildResult: candidateSource,
    latestAttempt: currentSection?.latestAttempt ?? null,
    latestAttemptStatus: currentSection?.latestAttemptStatus ?? 'unknown',
    historyStatus: currentSection?.historyStatus === 'unknown' ? 'unknown' : 'has-history',
    portfolioOverlay: {
      status: 'unavailable',
      unresolvedCodes: [],
      mappingSource: null,
      errors: [{ reason: 'client-overlay-unavailable' }],
    },
  }
  return {
    ...market,
    rows: candidate.rows.map((row) => {
      const { held: _held, ...marketRow } = row
      return marketRow
    }),
    provenance,
  }
}

/**
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
function nonNegativeInteger(value, fallback = 0) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= 0 ? Math.trunc(numeric) : fallback
}

/**
 * @param {unknown} value
 * @param {{ requested?: number, resolved?: number }} [fallback]
 */
function normalizeCoverage(value, fallback = {}) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const requested = nonNegativeInteger(raw.requested, nonNegativeInteger(fallback.requested))
  const resolved = Math.min(
    requested,
    nonNegativeInteger(raw.resolved, nonNegativeInteger(fallback.resolved))
  )
  return {
    requested,
    resolved,
    unavailable: Math.max(0, requested - resolved),
  }
}

/**
 * @param {unknown} row
 */
function isUsableHolding(row) {
  const status = String(row?.status || '')
  return Boolean(row && status !== 'fetch_failed' && status !== 'no_coverage')
}

/**
 * @param {unknown} section
 */
function sectionIsDegraded(section) {
  const status = String(section?.status || '')
  return (
    DEGRADED_SECTION_STATUSES.has(status) ||
    (status === 'window-exhausted' && section?.historyStatus !== 'zero-history') ||
    section?.storage?.degraded === true
  )
}

/**
 * Canonical producer/consumer contract for the chips overview. This is the only
 * response-level state machine; detailed section/storage metadata may explain a
 * state, but must not publish a second competing status flag.
 *
 * @param {{
 *   status: unknown,
 *   portfolioId: unknown,
 *   resolvedTradingDay?: unknown,
 *   version?: unknown,
 *   coverage?: unknown,
 * }} input
 */
export function createChipsProvenance(input) {
  const rawStatus = String(input?.status || '').trim()
  const status = CHIPS_PROVENANCE_STATUSES.has(rawStatus) ? rawStatus : 'unavailable'
  const rawVersion = String(input?.version || '').trim()
  return {
    status,
    portfolioId: normalizeChipsPortfolioId(input?.portfolioId),
    resolvedTradingDay: normalizeChipsTradingDay(input?.resolvedTradingDay),
    version: rawVersion || null,
    coverage: normalizeCoverage(input?.coverage),
  }
}

/**
 * Read the canonical contract. The legacy branch exists only for persisted LKG
 * entries and fixtures written before chips-overview-v2; new API responses are
 * required to carry `provenance`.
 *
 * @param {any} payload
 */
export function readChipsProvenance(payload) {
  const rows = Array.isArray(payload?.holdings) ? payload.holdings : []
  const inferredCoverage = {
    requested: rows.length,
    resolved: rows.filter(isUsableHolding).length,
  }
  const raw = payload?.provenance
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return createChipsProvenance({
      ...raw,
      coverage: normalizeCoverage(raw.coverage, inferredCoverage),
    })
  }

  const meta = payload?.meta && typeof payload.meta === 'object' ? payload.meta : {}
  const responseDegraded =
    meta.degraded === true ||
    meta.status === 'partial' ||
    meta.status === 'degraded' ||
    meta.loadAvailability === 'temporarily-unavailable' ||
    meta.storage?.degraded === true ||
    Object.values(meta.sections || {}).some(sectionIsDegraded)
  const hasUsableData =
    inferredCoverage.resolved > 0 ||
    Boolean(payload?.focusSeries && typeof payload.focusSeries === 'object') ||
    Boolean(Array.isArray(payload?.sectorFlow?.rows) && payload.sectorFlow.rows.length > 0)
  const resolvedTradingDay =
    normalizeChipsTradingDay(meta.snapshotDate) ||
    (hasUsableData ? normalizeChipsTradingDay(payload?.date) : null)
  const isFallback =
    payload?.focusSeries?.isFallback === true ||
    meta.freshness?.status === 'stale' ||
    Boolean(
      normalizeChipsTradingDay(meta.snapshotDate) &&
      normalizeChipsTradingDay(payload?.date) &&
      meta.snapshotDate !== payload.date
    )
  const status = responseDegraded
    ? 'degraded'
    : !hasUsableData
      ? 'unavailable'
      : isFallback
        ? 'fallback'
        : 'live'

  return createChipsProvenance({
    status,
    // This branch only runs when `provenance` is absent, so `raw` cannot carry
    // an identity here. Legacy payloads may carry the portfolio identity in meta.
    portfolioId: meta.portfolioId,
    resolvedTradingDay,
    version: meta.generatedAt || meta.cachedAt || null,
    coverage: inferredCoverage,
  })
}

/**
 * @param {any} payload
 */
export function isChipsResponseDegraded(payload) {
  return readChipsProvenance(payload).status === 'degraded'
}

/**
 * @param {any} payload
 */
export function shouldRefetchChipsOnRecovery(payload) {
  const status = readChipsProvenance(payload).status
  return hasChipsAwaiting(payload) || status === 'degraded' || status === 'unavailable'
}

/**
 * @param {any} payload
 */
export function chipsOverviewStaleTime(payload) {
  return shouldRefetchChipsOnRecovery(payload)
    ? CHIPS_OVERVIEW_DEGRADED_STALE_MS
    : CHIPS_OVERVIEW_HEALTHY_STALE_MS
}

/**
 * @param {{
 *   portfolioId?: unknown,
 *   codes?: ReadonlyArray<unknown>,
 *   date?: unknown,
 *   version?: unknown,
 * }} input
 */
export function buildChipsOverviewQueryKey(input = {}) {
  const portfolioId = normalizeChipsPortfolioId(input.portfolioId)
  const codes = [...new Set((input.codes || []).map((code) => String(code || '').trim()))]
    .filter(Boolean)
    .sort()
  const date = normalizeChipsTradingDay(input.date) || 'server-today'
  const version = String(input.version || CHIPS_OVERVIEW_CONTRACT_VERSION).trim()
  return ['chips', 'overview', portfolioId, date, version, codes.join('|')]
}
